import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import {
  DEFAULT_GLASS_APPEARANCE,
  MATERIAL_DEFAULTS,
  type AppEntry,
  type AppearanceCopyGroup,
  type LauncherSettings,
  type LauncherFontScript,
  type LauncherBehaviorPatch,
  type WallpaperSettings,
  type GlassAppearance,
  type GlassMaterial,
  type GlassPatch
} from '@shared/types'
import { DEFAULT_WALLPAPER_SETTINGS } from '@shared/types'
import { classicCatalog, effectWorks, effectiveClassicGlass, glassEditorSelection, nativeLaunchWork } from '@shared/classicAppearance'
import { effectiveSceneAtmosphere, sceneAtmosphereOptions } from '@shared/sceneAtmosphere'
import type { ThemePack } from '@shared/themePack'
import { resolveThemeSlot } from '@shared/themeChoice'
import { nativeBrandParameters, parameterStorageScope } from '@shared/themeParameters'
import { previewThemeEffect, useThemeLibrary } from '../theme/packRuntime'
import { currentWallpaper, isVideoFile } from '@shared/appEntry'
import { dataErrorDetails } from '@shared/dataErrors'
import { backgroundUrl, brandUrl, defaultIconUrl, iconUrl } from '../media'
import { applyGlass } from '../theme'
import { useDebouncedEntitySave } from '../useDebouncedEntitySave'
import { usePreparedWallpaper } from '../usePreparedWallpaper'
import Row, { RangeRow } from './KevinHudRow'
import AppearanceCopySettings from './AppearanceCopySettings'
import ParallaxSettingsPanel from './ParallaxSettingsPanel'
import AppearanceMixSettings from './AppearanceMixSettings'
import ThemeParameterSettings, {
  PackParameterSections,
  packParameterProps,
  type ParameterLayer
} from './ThemeParameterSettings'
import ColorPicker from './ColorPicker'
import Collapse from './Collapse'
import IconPicker from './IconPicker'
import { useLaunchPreview } from '../useLaunchPreview'
import type { LaunchPreviewRun } from '../launchPreview'
import Icon from './Icon'
import InlineEdit from './InlineEdit'
import Segmented from './Segmented'
import Select from './Select'
import Switch from './Switch'
import Sortable from './Sortable'
import SortableGrip from './SortableGrip'
import { showToast } from './toast'

export type AppearanceSection = 'app' | 'launcher' | 'wallpaper' | 'launch'
type GlassDraft = { value: GlassAppearance; savedAt?: string }

interface AppearanceViewProps {
  initialSection?: AppearanceSection | null
  entry: AppEntry | null
  launcher: LauncherSettings
  fonts: string[]
  onBack: () => void
  onPickIcon: () => void
  onResetIcon: () => void
  onPickLauncherIcon: () => void
  onClearLauncherIcon: () => void
  onSetLauncherFont: (script: LauncherFontScript, family: string | null) => void
  onSetBehavior: (patch: LauncherBehaviorPatch) => void
  onSetLaunchEffect: (effect: string) => void
  onPreviewLaunchEffect: (effect: string, origin?: HTMLElement | null) => LaunchPreviewRun | null | void
  onWallpaperAdd: () => void
  onWallpaperRemove: (id: string) => void
  onWallpaperReorder: (ids: string[]) => void
  onWallpaperSettings: (patch: Partial<WallpaperSettings>) => void
  onWallpaperSelect: (index: number) => void
  onWallpaperView: (index: number) => void
  onBgTuning: (blur: number, dim: number) => void
  flushBgTuning?: () => void
}

/** Short label + description for each glass material. */
const GLASS_MATERIAL_LABEL: Record<Exclude<GlassMaterial,'astral'|'starfrost'>, string> = {
  blur: '毛玻璃',
  mica: '云母',
  liquid: '液态',
  shine: '高光'
}

const GLASS_MATERIAL_DESC: Record<Exclude<GlassMaterial,'astral'|'starfrost'>, string> = {
  blur: '毛玻璃：经典磨砂质感',
  mica: '云母：更致密的磨砂质感',
  liquid: '液态玻璃：边缘像透镜一样放大背景',
  shine: '高光：液态玻璃边缘随周围颜色泛出高光'
}

function useNearViewport<ElementType extends HTMLElement>() {
  const ref = useRef<ElementType>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, visible] as const
}

/** One font row — only requests the font face once it scrolls into view. */
function FontItem({
  name,
  active,
  onPick
}: {
  name: string
  active: boolean
  onPick: () => void
}): ReactElement {
  const [ref, visible] = useNearViewport<HTMLButtonElement>()

  return (
    <button
      ref={ref}
      className={`font-item${active ? ' active' : ''}`}
      style={visible ? { fontFamily: name } : undefined}
      onClick={onPick}
    >
      {name}
    </button>
  )
}

const TRIGGER_LABELS: { value: WallpaperSettings['trigger']; label: string }[] = [
  { value: 'launcherStart', label: '启动器打开时' },
  { value: 'appSwitch', label: '切换应用时' },
  { value: 'appLaunch', label: '启动应用后' },
  { value: 'interval', label: '定时' }
]

function WallpaperThumbnail({ file }: { file: string }): ReactElement {
  const source = backgroundUrl(file)
  const [ref, visible] = useNearViewport<HTMLImageElement>()
  const prepared = usePreparedWallpaper(source, 46, 30, window.devicePixelRatio || 1, visible)
  return (
    <img
      ref={ref}
      className="wl-thumb"
      src={prepared?.source === source ? prepared?.image.url : undefined}
      alt=""
    />
  )
}

/** Wallpaper list + rotation + shared blur/dim. */
function WallpaperPanel({
  entry,
  copiedEntry,
  copying,
  copy,
  onAdd,
  onRemove,
  onReorder,
  onSettings,
  onSelect,
  onView,
  onBgTuning
}: {
  entry: AppEntry
  copiedEntry?: AppEntry
  copying: boolean
  copy: (sourceId: string) => Promise<AppEntry>
  onAdd: () => void
  onRemove: (id: string) => void
  onReorder: (ids: string[]) => void
  onSettings: (patch: Partial<WallpaperSettings>) => void
  onSelect: (index: number) => void
  onView: (index: number) => void
  onBgTuning: (blur: number, dim: number) => void
}): ReactElement {
  const settings = { ...DEFAULT_WALLPAPER_SETTINGS, ...entry.wallpaperSettings }
  const [depthEditor, setDepthEditor] = useState<{ wallpaperId: string | null; key: number } | null>(null)
  const nextDepthKey = useRef(0)
  const depthWallpaper = entry.wallpapers.find(({ id }) => id === depthEditor?.wallpaperId)
  const openDepthEditor = (wallpaperId: string | null): void => {
    setDepthEditor({ wallpaperId, key: ++nextDepthKey.current })
  }
  // Local blur/dim so the sliders track the pointer immediately (the persisted
  // value only round-trips after the debounced save).
  const [tuning, setTuning] = useState({ blur: entry.backgroundBlur, dim: entry.backgroundDim })
  const appliedCopy = useRef<AppEntry>()
  useLayoutEffect(() => {
    if (!copiedEntry || copiedEntry === appliedCopy.current) return
    appliedCopy.current = copiedEntry
    setTuning({ blur: entry.backgroundBlur, dim: entry.backgroundDim })
    setDepthEditor(null)
  }, [copiedEntry, entry.backgroundBlur, entry.backgroundDim])
  useLayoutEffect(() => {
    if (depthEditor && depthEditor.wallpaperId !== null && !depthWallpaper) setDepthEditor(null)
  }, [depthEditor, depthWallpaper])
  const setTuningAnd = (blur: number, dim: number): void => {
    if (copying) return
    setTuning({ blur, dim })
    onBgTuning(blur, dim)
  }
  return (
    <div className="appearance-wallpaper">
      <AppearanceCopySettings
        key={entry.id}
        entry={entry}
        group="wallpaper"
        copying={copying}
        copy={copy}
      />
      <div style={{ display: 'contents' }} ref={(node) => { if (node) node.inert = copying }}>
        <Row
          name="壁纸列表"
          desc={`共 ${entry.wallpapers.length} 张 · 拖动排序；点缩略图看大图，点名称切换为这张`}
        >
          <button className="btn sm" onClick={onAdd}>
            添加图片或视频
          </button>
        </Row>
        <Row name="应用默认视差" desc="未单独设置的壁纸使用这组参数">
          <button
            type="button"
            className="btn sm ghost"
            aria-expanded={depthEditor?.wallpaperId === null}
            onClick={() => {
              if (depthEditor?.wallpaperId === null) setDepthEditor(null)
              else openDepthEditor(null)
            }}
          >
            调整视差
          </button>
        </Row>
        {depthEditor && (depthEditor.wallpaperId === null || depthWallpaper) && (
          <ParallaxSettingsPanel
            key={depthEditor.key}
            entry={entry}
            wallpaper={depthWallpaper}
            onClose={() => setDepthEditor((current) => (current === depthEditor ? null : current))}
          />
        )}
        {entry.wallpapers.length === 0 ? (
          <div className="settings-empty">还没有壁纸，主页会使用默认背景。添加图片或视频后可直接选用。</div>
        ) : (
          <Sortable
            items={entry.wallpapers}
            getKey={(w) => w.id}
            onReorder={onReorder}
            renderItem={(wallpaper, index, handle) => (
              <div
                className={`wl-row${wallpaper.id === entry.wallpapers[entry.wallpaperIndex]?.id ? ' current' : ''}`}
              >
                <SortableGrip handle={handle} />
                <button className="wl-thumb-btn" title="查看大图" onClick={() => onView(index)}>
                  {isVideoFile(wallpaper.file) ? (
                    <video
                      className="wl-thumb"
                      src={`${backgroundUrl(wallpaper.file)}#t=0.1`}
                      muted
                      preload="metadata"
                    />
                  ) : (
                    <WallpaperThumbnail file={wallpaper.file} />
                  )}
                </button>
                <button
                  className="wl-name"
                  aria-current={wallpaper.id === entry.wallpapers[entry.wallpaperIndex]?.id || undefined}
                  title={`切换到「${wallpaper.name}」`}
                  onClick={() => onSelect(index)}
                >
                  {wallpaper.name}
                </button>
                <button
                  className="btn sm ghost"
                  title="从壁纸列表移除，不会删除原文件"
                  aria-label={`从列表移除「${wallpaper.name}」`}
                  onClick={() => onRemove(wallpaper.id)}
                >
                  从列表移除
                </button>
                <button className="btn sm" onClick={() => openDepthEditor(wallpaper.id)}>
                  2.5D 视差
                </button>
              </div>
            )}
          />
        )}
        <Row name="轮换方式" desc="随机：每次随机选一张；循环：按列表顺序依次切换">
          <Segmented
            value={settings.strategy}
            onChange={(value) => onSettings({ strategy: value as WallpaperSettings['strategy'] })}
            options={[
              { value: 'loop', label: '循环' },
              { value: 'random', label: '随机' }
            ]}
          />
        </Row>
        <Row name="轮换时机" desc="按设定时机自动切换到下一张壁纸">
          <Segmented
            value={settings.trigger}
            onChange={(value) => onSettings({ trigger: value as WallpaperSettings['trigger'] })}
            options={TRIGGER_LABELS.map((t) => ({ value: t.value, label: t.label }))}
          />
        </Row>
        {settings.trigger === 'interval' && (
          <Row name="定时间隔" desc="每隔多少分钟自动切换一张（1-1440）">
            <InlineEdit
              ariaLabel="定时间隔（分钟）"
              value={String(settings.intervalMinutes)}
              onCommit={(v) => {
                if (copying) return
                const n = Math.max(1, Math.min(1440, parseInt(v, 10) || settings.intervalMinutes))
                onSettings({ intervalMinutes: n })
              }}
            />
          </Row>
        )}
        <RangeRow
          name="背景模糊"
          desc="让壁纸更柔和，统一作用于该应用的全部壁纸"
          min={0}
          max={40}
          value={tuning.blur}
          display={(v) => v + ' px'}
          onChange={(v) => setTuningAnd(v, tuning.dim)}
        />
        <RangeRow
          name="背景压暗"
          desc="调暗壁纸，让上方文字更清晰"
          min={0}
          max={100}
          value={tuning.dim}
          display={(v) => v + '%'}
          onChange={(v) => setTuningAnd(tuning.blur, v)}
        />
      </div>
    </div>
  )
}

export default function AppearanceView({
  initialSection,
  entry,
  launcher,
  fonts,
  onBack,
  onPickIcon,
  onResetIcon,
  onPickLauncherIcon,
  onClearLauncherIcon,
  onSetLauncherFont,
  onSetBehavior,
  onSetLaunchEffect,
  onPreviewLaunchEffect,
  onWallpaperAdd,
  onWallpaperRemove,
  onWallpaperReorder,
  onWallpaperSettings,
  onWallpaperSelect,
  onWallpaperView,
  onBgTuning,
  flushBgTuning
}: AppearanceViewProps): ReactElement {
  const entryId = entry?.id
  const [selectedTab, setTab] = useState<'app' | 'launcher'>(
    initialSection === 'launcher' ? 'launcher' : 'app'
  )
  const tab = entry ? selectedTab : 'launcher'
  const page = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!initialSection) return
    setTab(initialSection === 'launcher' ? 'launcher' : 'app')
    const raf = requestAnimationFrame(() =>
      page.current
        ?.querySelector('[data-appearance-section="' + initialSection + '"]')
        ?.scrollIntoView({ block: 'start' })
    )
    return () => cancelAnimationFrame(raf)
  }, [initialSection, entryId])
  const [fontTarget, setFontTarget] = useState<LauncherFontScript | null>(null)
  const [showColor, setShowColor] = useState(false)
  const [glassOpen, setGlassOpen] = useState(false)
  const library = useThemeLibrary()
  const classics = classicCatalog(library)
  const launchWorks = effectWorks('launchTransition', library)
  const clickWorks = effectWorks('click', library)
  const savedLaunch = entry?.launchWork ?? (library && resolveThemeSlot(library.choice, ['transition','launchButton'], 'launchTransition')) ?? entry?.launchEffect ?? 'none'
  const launchValue = savedLaunch === 'starsnow' || savedLaunch === 'mitia' ? nativeLaunchWork(savedLaunch, library) : savedLaunch === 'off' || savedLaunch === 'default' ? 'none' : savedLaunch
  const launchWork = launchWorks.find(w => w.id === launchValue)
  const launchLabel = launchWork?.label ?? launchValue
  const clickValue = library?.choice.click ?? 'off'
  const clickHost = useRef<HTMLDivElement>(null)
  const launchPreview = useLaunchPreview({
    effect: launchValue,
    label: launchLabel,
    play: onPreviewLaunchEffect,
    onUnavailable: showToast
  })
  const [clickSample, setClickSample] = useState<{slot:'click'|'hold'; stamp:number} | null>(null)
  useEffect(() => {
    setClickSample(null)
    // A preview belongs to the app/tab that started it. Switching either one
    // must stop the previous overlay rather than letting it finish out of place.
    launchPreview.cancel()
  }, [tab, entryId, launchPreview.cancel])
  useEffect(() => {
    if (clickSample && clickHost.current && library) {
      return previewThemeEffect(clickSample.slot, clickHost.current, clickValue, library)
    }
    return undefined
  }, [clickSample, clickValue, library])
  const autoTheme = !!entry?.autoTheme
  const currentIcon = iconUrl(entry?.iconFile ?? null)
  const wallpaper = entry ? currentWallpaper(entry) : null
  const canExtractTheme = !!wallpaper && !isVideoFile(wallpaper.file)
  // Live glass editing: apply immediately (so dragging feels instant) and
  // persist once the user stops (debounced), without re-rendering the whole app.
  const [glass, setGlass] = useState<GlassAppearance>(entry?.glass ?? DEFAULT_GLASS_APPEARANCE)
  const { native, materials, pinned, inherited, current: materialWork } = glassEditorSelection(glass, library)
  const blurLabel = inherited ? '跟随主题 · ' + inherited.name : GLASS_MATERIAL_LABEL.blur
  const sceneAtmospheres = sceneAtmosphereOptions(library)
  const sceneAtmosphereValue = effectiveSceneAtmosphere(library, launcher.sceneAtmosphere)
  const sceneAtmosphereUnavailable =
    !!library && sceneAtmosphereValue !== launcher.sceneAtmosphere
  const atmosphere = sceneAtmospheres.find(option => option.id === sceneAtmosphereValue)
  const sceneAtmosphereDescription = sceneAtmosphereUnavailable
    ? '已选氛围所属扩展当前不可用，正在显示“无”，重新启用后会恢复原选择'
    : atmosphere?.description
  const materialOptions = [
    ...(['blur','mica','liquid','shine'] as const).map(id => ({value:id,label:id === 'blur' ? blurLabel : GLASS_MATERIAL_LABEL[id]})),
    ...(classics?.materials ?? []).map(m => ({value:m.id,label:m.label})), ...materials
  ]
  // Inherited previews use the same launcher values as the live runtime: the
  // app's current theme colour (manual or wallpaper-extracted) is applied first,
  // then explicit app overrides are layered on top by `packParameterProps`.
  const inheritedParams = library
    ? nativeBrandParameters(library.packs, library.choice.params, entry?.themeColor ?? null)
    : {}
  function parameters(
    pack: ThemePack | undefined,
    scope: string,
    layers: ParameterLayer[] = ['app', 'launcher']
  ) {
    if (!library || !pack) return null
    const declared = pack.parameters.filter(p => p.scope === scope)
    if (!declared.length) return null
    return layers.map(layer => {
      if (!declared.some(p => parameterStorageScope(p) === layer)) return null
      return <ThemeParameterSettings key={[entry?.id, pack.manifest.id, scope, layer].join('/')}
        {...packParameterProps(pack, scope, library.choice.params, e => showToast(String(e)), entry ?? undefined, {
          layer,
          effective: inheritedParams
        })}/>
    })
  }
  // Packs whose application-level parameters are not already rendered inline
  // by the material or launch sections above.
  const appParameterPacks = (() => {
    if (!library || !entry) return [] as { pack: ThemePack; exclude: Set<string> }[]
    const found = new Map<string, { pack: ThemePack; exclude: Set<string> }>()
    const add = (pack: ThemePack | undefined, ...exclude: (string | undefined)[]) => {
      if (!pack || library.choice.disabled.includes(pack.manifest.id)) return
      const current = found.get(pack.manifest.id)
      if (current) {
        for (const scope of exclude) if (scope) current.exclude.add(scope)
      } else {
        found.set(pack.manifest.id, { pack, exclude: new Set(exclude.filter((s): s is string => !!s)) })
      }
    }
    add(library.packs.find(p => p.manifest.id === library.choice.global))
    for (const id of Object.values(library.choice.areas))
      add(library.packs.find(p => p.manifest.id === id))
    for (const scope of Object.values(library.choice.scopes))
      add(library.packs.find(p => p.manifest.id === scope.theme))
    if (launchWork) add(library.packs.find(p => p.manifest.id === launchValue), 'transition.launch')
    add(materialWork?.pack, materialWork?.scope)
    add(library.packs.find(p => p.manifest.id === library.choice.click))
    add(library.packs.find(p => p.manifest.id === entry.kevinHud?.skin))
    return [...found.values()]
  })()
  const visibleAppParameterPacks = appParameterPacks.filter(({ pack, exclude }) =>
    pack.parameters.some(p => p.scope !== 'hud' && !exclude.has(p.scope) &&
      parameterStorageScope(p) === 'app'))
  const hasAppParameters = visibleAppParameterPacks.length > 0
  const glassRef = useRef<GlassAppearance>(entry?.glass ?? DEFAULT_GLASS_APPEARANCE)
  const glassRaf = useRef(0)
  const glassDrafts = useRef(new Map<string, GlassDraft>())
  const activeEntryId = useRef(entryId)
  const copies = useRef(new Set<string>())
  const [copying, setCopying] = useState<ReadonlySet<string>>(() => new Set())
  const [wallpaperCopies, setWallpaperCopies] = useState<ReadonlyMap<string, AppEntry>>(() => new Map())
  const scheduleSave = useDebouncedEntitySave()
  const copyingGlass = copying.has(`glass:${entryId}`)
  const copyingWallpaper = copying.has(`wallpaper:${entryId}`)
  const copiedWallpaper = entryId ? wallpaperCopies.get(entryId) : undefined

  const presentGlass = useCallback((value: GlassAppearance): void => {
    glassRef.current = value
    setGlass(value)
    if (!glassRaf.current) {
      glassRaf.current = requestAnimationFrame(() => {
        glassRaf.current = 0
        applyGlass(effectiveClassicGlass(glassRef.current, library))
      })
    }
  }, [library])

  useLayoutEffect(() => {
    activeEntryId.current = entryId
    return () => {
      activeEntryId.current = undefined
      cancelAnimationFrame(glassRaf.current)
      glassRaf.current = 0
    }
  }, [entryId])

  const storedGlass = entry?.glass
  const storedAt = entry?.updatedAt
  useLayoutEffect(() => {
    const draft = entryId ? glassDrafts.current.get(entryId) : undefined
    if (draft && (!draft.savedAt || !storedAt || storedAt < draft.savedAt)) {
      // The app-list refresh can lag behind the save, including during a switch.
      presentGlass(draft.value)
      return
    }
    if (draft && entryId) glassDrafts.current.delete(entryId)
    const next = storedGlass ?? DEFAULT_GLASS_APPEARANCE
    if (JSON.stringify(next) !== JSON.stringify(glassRef.current)) presentGlass(next)
  }, [entryId, presentGlass, storedAt, storedGlass])

  const updateGlass = useCallback(
    (patch: GlassPatch): void => {
      if (!entryId || copies.current.has(`glass:${entryId}`)) return
      // Switching material loads that material's recommended parameters.
      const next =
        patch.material && patch.material !== glassRef.current.material
          ? { ...MATERIAL_DEFAULTS[patch.material], ...patch }
          : { ...DEFAULT_GLASS_APPEARANCE, ...glassRef.current, ...patch }
      const draft: GlassDraft = { value: next }
      glassDrafts.current.set(entryId, draft)
      presentGlass(next)
      scheduleSave(entryId, 200, () => {
        void window.api
          .setGlass(entryId, next)
          .then(
            (updated) => {
              if (glassDrafts.current.get(entryId) !== draft) return
              draft.savedAt = updated.updatedAt
              draft.value = updated.glass
              if (activeEntryId.current === entryId) presentGlass(updated.glass)
            },
            (error: unknown) => {
              if (glassDrafts.current.get(entryId) === draft) glassDrafts.current.delete(entryId)
              const detail =
                dataErrorDetails(error)?.message ?? (error instanceof Error ? error.message : String(error))
              showToast(`玻璃材质保存失败：${detail}`)
            }
          )
      })
    },
    [entryId, presentGlass, scheduleSave]
  )

  const selectMaterial = (value: string) => {
    const work = materials.find(m => m.value === value)
    updateGlass(work ? {material:'blur', work:value} : {material:value as GlassMaterial, work:null})
  }

  const copyAppearance = async (targetId: string, sourceId: string, group: AppearanceCopyGroup) => {
    const key = `${group}:${targetId}`
    if (copies.current.has(key)) throw new Error('正在复制设置')
    copies.current.add(key)
    setCopying(new Set(copies.current))
    try {
      if (group === 'glass') {
        scheduleSave.flush(sourceId)
        scheduleSave.flush(targetId)
      } else {
        flushBgTuning?.()
      }
      const updated = await window.api.copyAppAppearance(targetId, sourceId, group)
      if (group === 'glass') {
        glassDrafts.current.set(targetId, { value: updated.glass, savedAt: updated.updatedAt })
        if (activeEntryId.current === targetId) presentGlass(updated.glass)
      } else {
        setWallpaperCopies((previous) => new Map(previous).set(targetId, updated))
      }
      return updated
    } finally {
      copies.current.delete(key)
      setCopying(new Set(copies.current))
    }
  }

  return (
    <div className="page appearance-page" ref={page}>
      <div className="page-header">
        <div>
          <h1 className="page-title">外观</h1>
          <p className="page-subtitle">
            {tab === 'app' && entry ? '应用外观 · ' + entry.name : '启动器外观'}
          </p>
        </div>
        <div className="page-actions">
          {entry && (
            <Segmented
              variant="tab"
              value={tab}
              options={[
                { value: 'app', label: '应用外观' },
                { value: 'launcher', label: '启动器外观' }
              ]}
              onChange={(v) => setTab(v === 'launcher' ? 'launcher' : 'app')}
            />
          )}
          <button className="btn ghost page-back" onClick={onBack}>
            <Icon name="chevronLeft" size={16} />返回主页
          </button>
        </div>
      </div>
      <div className="page-body">
        {tab === 'app' && entry ? (
          <div className="settings" data-appearance-section="app">
            <IconPicker
              small
              src={currentIcon}
              label="应用图标"
              desc="可选图片，或从 exe / bat / lnk 提取图标；选好后可拖动、缩放并截取方形区域。"
              onPick={onPickIcon}
              onClear={onResetIcon}
            />

            <div className="settings-group-title">主题色与玻璃</div>
            <Collapse
              open={!autoTheme && showColor}
              header={
                <Row
                  name="主题色"
                  desc={
                    autoTheme
                      ? '自动从当前壁纸提取'
                      : `自定义主题色${entry.themeColor ? `（${entry.themeColor}）` : '（默认品牌蓝）'}`
                  }
                  action={
                    <div className="media-row" style={{ gap: 8 }}>
                      <Switch
                        checked={autoTheme}
                        label="自动"
                        title="自动从当前壁纸提取主题色"
                        onChange={(value) => void window.api.setAutoTheme(entry.id, value)}
                      />
                      {!autoTheme && (
                        <>
                          <button
                            type="button"
                            className="color-trigger"
                            title={showColor ? '收起主题色选择' : '自定义主题色'}
                            aria-label={showColor ? '收起主题色选择' : '自定义主题色'}
                            aria-expanded={showColor}
                            aria-controls="theme-color-editor"
                            onClick={() => setShowColor((v) => !v)}
                          >
                            <span
                              className="color-trigger-fill"
                              style={{ background: entry.themeColor ?? '#3778e5' }}
                            />
                          </button>
                          <button
                            className="btn sm"
                            disabled={!canExtractTheme}
                            onClick={() => void window.api.extractThemeColor(entry.id)}
                            title={
                              canExtractTheme ? '从当前壁纸提取主题色' : '视频壁纸或未设置壁纸时无法提取'
                            }
                          >
                            {canExtractTheme ? '从当前壁纸提取' : '当前壁纸不可提取'}
                          </button>
                          <button
                            className="btn sm ghost"
                            onClick={() => void window.api.setThemeColor(entry.id, null)}
                          >
                            恢复默认色
                          </button>
                        </>
                      )}
                    </div>
                  }
                />
              }
            >
              <div
                className="settings-color-panel"
                id="theme-color-editor"
                role="group"
                aria-label="自定义主题色"
              >
                <ColorPicker
                  value={entry.themeColor}
                  onChange={(hex) => void window.api.setThemeColor(entry.id, hex)}
                />
              </div>
            </Collapse>
            <Collapse
              open={glassOpen}
              header={
                <Row
                  name="玻璃材质"
                  desc={glass.work && !pinned ? '已选扩展材质暂停使用，当前跟随主题' :
                    materialWork ? pinned ? '已单独指定，切换整体主题时保留' : '随「' + materialWork.pack.manifest.name + '」切换，也可以为当前应用单独指定' :
                    glass.material === 'starfrost' || glass.material === 'astral'
                      ? classics?.materials.find(m => m.id === glass.material)?.description ?? '已选材质暂停使用，当前显示毛玻璃'
                      : GLASS_MATERIAL_DESC[glass.material]}
                  action={
                    <div className="media-row" style={{ gap: 8 }}>
                      <div style={{ display: 'contents' }} ref={(node) => { if (node) node.inert = copyingGlass }}>
                        {materials.length || glass.work
                          ? <Select ariaLabel="玻璃材质" value={glass.work ?? native}
                              options={materialOptions} placeholder="已选材质暂不可用" onChange={selectMaterial}/>
                          : <Segmented value={native} onChange={selectMaterial} options={materialOptions}/>}
                      </div>
                      <button
                        className={`btn sm ghost module-caret${glassOpen ? ' open' : ''}`}
                        title="调整玻璃细节"
                        aria-label="调整玻璃细节"
                        aria-expanded={glassOpen}
                        onClick={() => setGlassOpen((v) => !v)}
                      >
                        <Icon name="chevronDown" size={16} />
                      </button>
                      <button
                        className="btn sm ghost"
                        title="恢复当前材质的推荐参数"
                        aria-label="恢复当前材质的推荐参数"
                        disabled={copyingGlass}
                        onClick={() => {
                          updateGlass({ ...MATERIAL_DEFAULTS[glass.material] })
                          if (library && pinned) {
                            const {pack, scope} = pinned
                            for (const layer of ['app','launcher'] as const) {
                              const saved = packParameterProps(pack, scope, library.choice.params,
                                e => showToast(String(e)), entry, {layer, effective: inheritedParams})
                              if (Object.keys(saved.values).length)
                                void saved.onChange(Object.fromEntries(Object.keys(saved.values).map(id => [id, null])))
                            }
                          }
                        }}
                      >
                        重置参数
                      </button>
                    </div>
                  }
                />
              }
            >
              <AppearanceCopySettings
                key={entry.id}
                entry={entry}
                group="glass"
                copying={copyingGlass}
                copy={(sourceId) => copyAppearance(entry.id, sourceId, 'glass')}
              />
              <div style={{ display: 'contents' }} ref={(node) => { if (node) node.inert = copyingGlass }}>
                <RangeRow
                  name="玻璃亮度"
                  value={glass.brightness}
                  desc="调整玻璃底色明暗：0 偏黑，100 偏白"
                  min={0}
                  max={100}
                  display={(v) => String(v) + ''}
                  onChange={(brightness) => updateGlass({ brightness })}
                />
                <RangeRow
                  name="玻璃通透度"
                  value={glass.opacity}
                  desc="数值越大越能透出后面的壁纸；100 时只保留模糊等背景效果"
                  min={0}
                  max={100}
                  display={(v) => String(v) + ' %'}
                  onChange={(opacity) => updateGlass({ opacity })}
                />
                {materialWork && parameters(materialWork.pack, materialWork.scope)}
                {!materialWork && <RangeRow
                  name="玻璃模糊"
                  value={glass.blur}
                  desc="数值越大，玻璃后面的壁纸越朦胧"
                  min={0}
                  max={60}
                  display={(v) => String(v) + ' px'}
                  onChange={(blur) => updateGlass({ blur })}
                />}
                {!materialWork && (glass.material === 'blur' || glass.material === 'mica') && (
                  <RangeRow
                    name="背景色彩浓度"
                    value={glass.saturation}
                    desc="让透出的壁纸颜色更淡或更鲜艳（毛玻璃 / 云母）"
                    min={50}
                    max={200}
                    display={(v) => String(v) + ' %'}
                    onChange={(saturation) => updateGlass({ saturation })}
                  />
                )}
                {(glass.material === 'mica' ||
                  glass.material === 'starfrost' ||
                  glass.material === 'astral') && (
                  <RangeRow
                    name="颗粒"
                    value={glass.grain}
                    desc={
                      glass.material === 'starfrost'
                        ? '碎晶三角与星屑微光的强度'
                        : glass.material === 'astral'
                          ? '分子式纹理与金线的强度'
                          : '云母表面的颗粒质感'
                    }
                    min={0}
                    max={100}
                    display={(v) => String(v) + ''}
                    onChange={(grain) => updateGlass({ grain })}
                  />
                )}
                {(glass.material === 'liquid' || glass.material === 'shine') && (
                  <>
                    <RangeRow
                      name="按钮与开关折射"
                      value={glass.refraction}
                      desc="小按钮、开关边缘像透镜一样扭曲背景的程度；0 为关闭"
                      min={0}
                      max={200}
                      display={(v) => String(v) + ' %'}
                      onChange={(refraction) => updateGlass({ refraction })}
                    />
                    <RangeRow
                      name="卡片与弹窗折射"
                      value={glass.panelRefraction}
                      desc="卡片、弹窗等大面板边缘像透镜一样扭曲背景的程度；0 为关闭"
                      min={0}
                      max={200}
                      display={(v) => String(v) + ' %'}
                      onChange={(panelRefraction) => updateGlass({ panelRefraction })}
                    />
                    <RangeRow
                      name="边缘宽度"
                      value={glass.edgeWidth}
                      desc="折射从边缘向内延伸的宽度"
                      min={4}
                      max={100}
                      display={(v) => String(v) + ' px'}
                      onChange={(edgeWidth) => updateGlass({ edgeWidth })}
                    />
                    <RangeRow
                      name="边缘彩光"
                      value={glass.dispersion}
                      min={0}
                      max={100}
                      display={(v) => String(v) + ''}
                      desc="边缘彩虹分光的强度"
                      onChange={(dispersion) => updateGlass({ dispersion })}
                    />
                  </>
                )}
                {glass.material === 'shine' && (
                  <>
                    <RangeRow
                      name="高光强度"
                      value={glass.highlight}
                      min={0}
                      max={100}
                      display={(v) => String(v) + ' %'}
                      desc="边缘反光的明显程度"
                      onChange={(highlight) => updateGlass({ highlight })}
                    />
                    <RangeRow
                      name="高光角度"
                      value={glass.highlightAngle}
                      min={0}
                      max={360}
                      display={(v) => String(v) + '°'}
                      desc="光源方向，决定高光出现在哪一侧"
                      onChange={(highlightAngle) => updateGlass({ highlightAngle })}
                    />
                  </>
                )}
              </div>
            </Collapse>
            <div data-appearance-section="launch">
              <Row name="启动特效" desc={launchWork?.description}>
                <div className="media-row">
                  <Select ariaLabel="启动特效" value={launchValue} placeholder="已选特效暂不可用"
                    options={launchWorks.map(w => ({value:w.id,label:w.label}))}
                    onChange={work => {
                      onSetLaunchEffect(work)
                      // The selection itself is the preview intent. Use the new
                      // id immediately so a slow save/list refresh cannot make
                      // the old option replay over the user's choice.
                      launchPreview.preview(work)
                    }}/>
                  <button type="button" className="btn sm ghost" ref={launchPreview.buttonRef}
                    aria-label={launchPreview.playing ? `正在预览启动特效：${launchLabel}` : `预览启动特效：${launchLabel}`}
                    aria-busy={launchPreview.playing || undefined}
                    title={`预览「${launchLabel}」`}
                    data-preview-effect={launchValue}
                    disabled={launchValue === 'none' || !launchWork}
                    onClick={() => launchPreview.preview()}>预览</button>
                </div>
              </Row>
              {parameters(launchWork ? library?.packs.find(p => p.manifest.id === launchValue) : undefined, 'transition.launch')}
            </div>
            {hasAppParameters && <>
              <div className="settings-group-title">扩展参数（按应用）</div>
              {visibleAppParameterPacks.map(({ pack, exclude }) => (
                <div key={pack.manifest.id} data-extension-parameters={pack.manifest.id}>
                  {visibleAppParameterPacks.length > 1 &&
                    <div className="settings-group-title">{pack.manifest.name}</div>}
                  <PackParameterSections
                    pack={pack}
                    layer="app"
                    saved={library!.choice.params}
                    app={entry}
                    effective={inheritedParams}
                    excludeScopes={new Set([...exclude, 'hud'])}
                    onError={error => showToast(String(error))}
                  />
                </div>
              ))}
            </>}
            <div data-appearance-section="wallpaper" className="settings-group-title">
              壁纸
            </div>
            <WallpaperPanel
              key={entry.id}
              entry={copiedWallpaper && copiedWallpaper.updatedAt > entry.updatedAt ? copiedWallpaper : entry}
              copiedEntry={copiedWallpaper}
              copying={copyingWallpaper}
              copy={(sourceId) => copyAppearance(entry.id, sourceId, 'wallpaper')}
              onAdd={onWallpaperAdd}
              onRemove={onWallpaperRemove}
              onReorder={onWallpaperReorder}
              onSettings={onWallpaperSettings}
              onSelect={onWallpaperSelect}
              onView={onWallpaperView}
              onBgTuning={onBgTuning}
            />
          </div>
        ) : (
          <div className="settings" data-appearance-section="launcher">
            <IconPicker
              src={launcher.iconFile ? (brandUrl(launcher.iconFile) ?? '') : defaultIconUrl()}
              label="启动器图标"
              desc="支持图片，或从 exe / bat / lnk 提取图标；选好后可拖动、缩放并截取方形区域。"
              onPick={onPickLauncherIcon}
              onClear={launcher.iconFile ? onClearLauncherIcon : undefined}
            />
            <section className="settings-section theme-library"><AppearanceMixSettings legacyAreas={launcher.themeAreas} /></section>
            <Row name="场景氛围" desc={sceneAtmosphereDescription}>
              <Select
                ariaLabel="场景氛围"
                value={sceneAtmosphereValue}
                options={sceneAtmospheres.map(option => ({ value: option.id, label: option.label }))}
                onChange={value => onSetBehavior({ sceneAtmosphere: value })}
              />
            </Row>
            {atmosphere?.pack?.ambienceId && parameters(atmosphere.pack, 'ambience.' + atmosphere.pack.ambienceId, ['launcher'])}
            <Row name="点击与长按特效">
              <div className="media-row">
                <Select ariaLabel="点击与长按特效" value={clickValue === 'default' ? 'off' : clickValue}
                  placeholder="已选特效暂不可用" options={clickWorks.map(w => ({value:w.id,label:w.label}))}
                  onChange={click => {
                    setClickSample(null)
                    void window.api.themeChoose({click}).catch(error => showToast(String(error)))
                  }}/>
                {(['click','hold'] as const).map(slot => <button type="button" className="btn sm ghost" key={slot}
                  aria-label={slot === 'click' ? '预览启动器点击特效' : '预览启动器长按特效'}
                  disabled={!classics?.clicks.some(w => w.id === clickValue) && !library?.packs.some(p => p.manifest.id === clickValue && p[slot] && clickWorks.some(w => w.id === clickValue))}
                  onClick={() => setClickSample({slot, stamp:performance.now()})}>
                  {slot === 'click' ? '预览点击' : '预览长按'}</button>)}
              </div>
            </Row>
            {(['effect.click','effect.hold'] as const).map(scope =>
              parameters(clickWorks.some(w => w.id === clickValue) ? library?.packs.find(p => p.manifest.id === clickValue) : undefined, scope, ['launcher']))}
            {clickSample && <div className="appearance-effect-preview" key={clickSample.stamp} ref={clickHost} aria-label="点击与长按预览画布"/>}

            {[
              {
                script: 'en' as const,
                name: '英文字体',
                hint: '英文、数字与半角符号',
                value: launcher.fontFamilyEn
              },
              {
                script: 'zh' as const,
                name: '中文字体',
                hint: '中文与全角标点',
                value: launcher.fontFamilyZh
              }
            ].map(({ script, name, hint, value }) => (
              <Fragment key={script}>
                <Collapse
                  open={fontTarget === script}
                  header={
                    <Row
                      name={name}
                      desc={`${hint} · ${value ?? '默认（跟随系统）'}`}
                      action={
                        <div className="media-row" style={{ gap: 8 }}>
                          {value !== null && (
                            <button className="btn sm ghost" onClick={() => onSetLauncherFont(script, null)}>
                              恢复默认
                            </button>
                          )}
                          <button
                            className="btn sm"
                            aria-expanded={fontTarget === script}
                            onClick={() => setFontTarget((current) => (current === script ? null : script))}
                          >
                            {fontTarget === script ? '收起' : '选择字体'}
                          </button>
                        </div>
                      }
                    />
                  }
                >
                  {/* Mount the large list only for the one open picker. */}
                  {fontTarget === script && (
                    <div className="font-list">
                      {fonts.length === 0 ? (
                        <div className="font-empty">正在读取本机字体…</div>
                      ) : (
                        fonts.map((font) => (
                          <FontItem
                            key={font}
                            name={font}
                            active={value === font}
                            onPick={() => {
                              onSetLauncherFont(script, font)
                              setFontTarget(null)
                            }}
                          />
                        ))
                      )}
                    </div>
                  )}
                </Collapse>
              </Fragment>
            ))}

            <Row
              name="侧边栏材质"
              desc={
                launcher.sidebarMaterial ? '侧边栏使用当前应用的玻璃材质与亮度' : '侧边栏使用主题色纯色背景'
              }
              action={
                <Switch
                  checked={launcher.sidebarMaterial}
                  label="启用"
                  title="侧边栏是否使用当前应用的玻璃材质"
                  onChange={(value) => onSetBehavior({ sidebarMaterial: value })}
                />
              }
            />
          </div>
        )}
      </div>
    </div>
  )
}
