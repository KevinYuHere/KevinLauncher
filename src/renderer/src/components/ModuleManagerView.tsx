import Row from './KevinHudRow'
import { ExtensionModulesManager } from '../theme/moduleRuntime'
import { useThemeLibrary } from '../theme/packRuntime'
import { extensionEnabled, OFFICIAL_KEVIN_HUD } from '@shared/officialExtensions'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  DEFAULT_HOME_MODULE,
  HOME_MODULES,
  type AppEntry,
  type HomeModuleId,
  type HomeModuleState,
  type LaunchMethod,
  type LinkedLaunch
} from '@shared/types'
import {
  DEFAULT_KEVIN_HUD,
  normalizeKevinHudConfig,
  type KevinHudConfig
} from '@shared/kevinHud'
import Switch from './Switch'
import Icon from './Icon'
import Sortable, { type SortableHandle } from './Sortable'
import SortableGrip from './SortableGrip'
import Checkbox from './Checkbox'
import Collapse from './Collapse'
import Select from './Select'
import InlineEdit from './InlineEdit'
import LaunchMethodsEditor from './LaunchMethodsEditor'
import KevinHudSettings from './KevinHudSettings'
import DailyReminderSettings from './DailyReminderSettings'

interface ModuleManagerViewProps {
  onExtensionPage: (pack: string,id: string) => void
  entry: AppEntry
  linkedLaunches: LinkedLaunch[]
  onSetModule: (moduleId: HomeModuleId, patch: Partial<HomeModuleState>) => void
  onResetModulePosition: (moduleId: HomeModuleId) => void
  onOpenAppearance: (section: 'wallpaper' | 'launch') => void
  onSetModuleLabel: (label: string | null) => void
  onSetLaunchMethods: (methods: LaunchMethod[], defaultId: string) => Promise<void>
  onSetAppLinked: (ids: string[], defaultId: string | null) => void
  /** Jump to the linked-launch page with the given entry expanded. */
  onEditLinkedLaunch: (id: string) => void
  /** A settings section to open expanded (jumped to from app settings). */
  initialExpanded?: HomeModuleId | null
  reminderRequest: number
  onReminderApp: (id: string) => void
  onReminderHome: (id: string) => void
}

const HAS_SETTINGS: HomeModuleId[] = ['info', 'playtime', 'launch', 'wallpaper', 'linkedLaunch']

/** Read this app's HUD config; historical entries simply get the defaults. */
function readKevinHud(entry: AppEntry): KevinHudConfig {
  return normalizeKevinHudConfig(entry.kevinHud ?? DEFAULT_KEVIN_HUD)
}

/**
 * Persist through the normal app-config patch path. The main-process app store
 * already serializes these writes and re-normalizes the HUD config, so the
 * editor only has to capture the app id with each change.
 */
async function saveKevinHud(appId: string, config: KevinHudConfig): Promise<unknown> {
  return window.api.updateApp(appId, { kevinHud: config })
}

/** Per-app linked-launch selection / order / default. */
function LinkedPanel({
  entry,
  linkedLaunches,
  onSetAppLinked,
  onEdit
}: {
  entry: AppEntry
  linkedLaunches: LinkedLaunch[]
  onSetAppLinked: (ids: string[], defaultId: string | null) => void
  onEdit: (id: string) => void
}): ReactElement {
  const selected = entry.linkedLaunchIds.filter((id) => linkedLaunches.some((l) => l.id === id))
  const defaultId = entry.defaultLinkedLaunchId ?? selected[0] ?? null
  const items = selected
    .map((id) => linkedLaunches.find((l) => l.id === id))
    .filter((l): l is LinkedLaunch => !!l)
  const def = items.find((l) => l.id === defaultId) ?? items[0] ?? null
  const others = def ? items.filter((l) => l.id !== def.id) : items

  const apply = (nextOthers: LinkedLaunch[], nextDef: string | null): void => {
    const all = def ? [def, ...nextOthers] : nextOthers
    const chosen = nextDef ?? def?.id ?? null
    const ids = all.map((l) => l.id)
    onSetAppLinked(ids, chosen && ids.includes(chosen) ? chosen : (ids[0] ?? null))
  }

  const toggle = (id: string, on: boolean): void => {
    const ids = on ? [...selected, id] : selected.filter((x) => x !== id)
    onSetAppLinked(ids, defaultId && ids.includes(defaultId) ? defaultId : (ids[0] ?? null))
  }

  const row = (
    item: LinkedLaunch,
    handle: SortableHandle | null,
    _isDefault: boolean
  ): ReactElement => (
    <div className="wl-row">
      {handle ? (
        <SortableGrip handle={handle} />
      ) : (
        <span className="method-index">默认</span>
      )}
      <button className="wl-name" title="编辑这个关联启动" onClick={() => onEdit(item.id)}>
        {item.name}
      </button>
      <button
        className="btn sm ghost"
        disabled={items.length <= 1}
        onClick={() => toggle(item.id, false)}
      >
        取消关联
      </button>
    </div>
  )

  return (
    <div className="settings">
      <Row name="关联启动项" desc="选择要显示在这个应用上的关联启动，并可调整顺序">
        <span className="hint">{selected.length > 0 ? `已选 ${selected.length} 项` : '未选择'}</span>
      </Row>
      {linkedLaunches.length === 0 ? (
        <div className="settings-empty">还没有关联启动项，请先到「关联启动」页面添加。</div>
      ) : (
        <>
          <Row name="默认关联启动" desc="点击主页关联启动按钮时默认启动的项">
            <Select
              ariaLabel="默认关联启动"
              value={defaultId ?? ''}
              options={items.map((l) => ({ value: l.id, label: l.name }))}
              onChange={(value) => apply(others, value)}
            />
          </Row>
          {def && row(def, null, true)}
          <Sortable
            items={others}
            getKey={(l) => l.id}
            onReorder={(ids) => {
              const byId = new Map(others.map((l) => [l.id, l]))
              apply(ids.map((id) => byId.get(id)).filter((l): l is LinkedLaunch => !!l), def?.id ?? null)
            }}
            renderItem={(item, _index, handle) => row(item, handle, false)}
          />
          <div className="check-group-title">可添加的关联启动</div>
          <div className="ll-apps">
            {linkedLaunches
              .filter((l) => !selected.includes(l.id))
              .map((item) => (
                <Checkbox
                  key={item.id}
                  checked={false}
                  onChange={() => toggle(item.id, true)}
                  label={item.name}
                />
              ))}
            {linkedLaunches.every((l) => selected.includes(l.id)) && (
              <span className="hint">全部已添加</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export default function ModuleManagerView({
  onExtensionPage,
  entry,
  linkedLaunches,
  onSetModule,
  onResetModulePosition,
  onSetModuleLabel,
  onOpenAppearance,
  onSetLaunchMethods,
  onSetAppLinked,
  onEditLinkedLaunch,
  reminderRequest,
  onReminderApp,
  onReminderHome,
  initialExpanded
}: ModuleManagerViewProps): ReactElement {
  const [expanded, setExpanded] = useState<HomeModuleId | null>(initialExpanded ?? null)
  const pageRef = useRef<HTMLDivElement>(null)
  const library = useThemeLibrary()

  useEffect(() => {
    if (!initialExpanded) return
    setExpanded(initialExpanded)
    const timer = window.setTimeout(() => {
      const page = pageRef.current?.closest<HTMLElement>('.page')
      const el = page?.querySelector<HTMLElement>(
        `[data-module-id="${CSS.escape(initialExpanded)}"]`
      )
      if (page && el) {
        const top =
          el.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop - 80
        page.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      }
    }, 80)
    return () => window.clearTimeout(timer)
  }, [initialExpanded, reminderRequest])

  const hasLinked = entry.linkedLaunchIds.some((id) => linkedLaunches.some((l) => l.id === id))

  return (
    <div ref={pageRef}>
        <ExtensionModulesManager onPage={onExtensionPage} app={entry} />
        {extensionEnabled(library, OFFICIAL_KEVIN_HUD) && <KevinHudSettings
          key={entry.id}
          appId={entry.id}
          appName={entry.name}
          nativeBrand={entry.themeColor}
          appParams={entry.themeWorkParams}
          config={readKevinHud(entry)}
          updatedAt={entry.updatedAt}
          onSave={saveKevinHud}
          onPreview={(appId, config) => window.api.kevinHudPreview(appId, config)}
          onDismissPreview={() => window.api.kevinHudDismissPreview()}
          onUpdateLive={(appId, config) =>
            window.api.kevinHudUpdateLive(appId, config)
          }
        />}
        <div className="kh-modules-section">
          <div className="kh-section-label">主页模块</div>
          <div className="settings">
            {HOME_MODULES.map((module) => {
              const state: HomeModuleState = {
                ...DEFAULT_HOME_MODULE,
                ...(entry.homeModules?.[module.id] ?? {})
              }
              const hasSettings = HAS_SETTINGS.includes(module.id)
              const open = expanded === module.id
              const note =
                module.id === 'linkedLaunch' && !hasLinked ? '（还没有为这个应用添加关联启动）' : ''
              return (
                <div className="module-row" key={module.id} data-module-id={module.id}>
                  <Collapse
                    open={hasSettings && open}
                    header={
                      <Row name={module.name} desc={module.desc + note}>
                        <div className="module-controls">
                          <Switch
                            checked={state.visible}
                            disabled={!module.hideable}
                            label="显示"
                            title={module.hideable ? '是否在主页显示' : '启动按钮不可隐藏'}
                            onChange={(visible) => onSetModule(module.id, { visible })}
                          />
                          <Switch
                            checked={state.draggable}
                            label="可拖动"
                            title="是否允许在主页拖动"
                            onChange={(draggable) => onSetModule(module.id, { draggable })}
                          />
                          <button
                            className="btn sm ghost"
                            disabled={state.x === null && state.y === null}
                            onClick={() => onResetModulePosition(module.id)}
                          >
                            重置位置
                          </button>
                          {hasSettings && (
                            <button
                              className={`btn sm ghost module-caret${open ? ' open' : ''}`}
                              title="模块设置"
                              aria-label="模块设置"
                              aria-expanded={open}
                              onClick={() => setExpanded(open ? null : module.id)}
                            >
                              <Icon name="chevronDown" size={16} />
                            </button>
                          )}
                        </div>
                      </Row>
                    }
                  >
                    {module.id === 'playtime' && open && (
                      <DailyReminderSettings key={entry.id} id={entry.id} onSelect={onReminderApp} onHome={onReminderHome} />
                    )}
                    {module.id === 'info' && (
                      <Row name="模块文字" desc="信息卡片中显示的名称；留空则使用绑定的游戏模块名">
                        <InlineEdit
                          ariaLabel="模块文字"
                          value={entry.moduleLabel ?? ''}
                          placeholder="例如：原神"
                          onCommit={(v) => onSetModuleLabel(v.trim() ? v.trim() : null)}
                        />
                      </Row>
                    )}
                    {module.id === 'launch' && (
                      <LaunchMethodsEditor
                        key={entry.id}
                        methods={entry.launchMethods}
                        defaultId={entry.defaultLaunchMethodId}
                        onChange={onSetLaunchMethods}
                      />
                    )}
                    {(module.id === 'wallpaper' || module.id === 'launch') && (
                      <Row name={module.id === 'wallpaper' ? '壁纸外观' : '启动特效'} desc="在外观页调整当前应用的设置">
                        <button className="btn sm ghost" onClick={() => onOpenAppearance(module.id === 'wallpaper' ? 'wallpaper' : 'launch')}>前往外观</button>
                      </Row>
                    )}
                    {module.id === 'linkedLaunch' && (
                      <LinkedPanel
                        entry={entry}
                        linkedLaunches={linkedLaunches}
                        onSetAppLinked={onSetAppLinked}
                        onEdit={onEditLinkedLaunch}
                      />
                    )}
                  </Collapse>
                </div>
              )
            })}
          </div>
        </div>
    </div>
  )
}
