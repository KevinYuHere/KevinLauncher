import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { AppEntry, LinkedLaunch } from '@shared/types'
import Sortable from './Sortable'
import SortableGrip from './SortableGrip'
import Switch from './Switch'
import Checkbox from './Checkbox'
import Collapse from './Collapse'
import InlineEdit from './InlineEdit'
import { renderLaunchFields } from './LaunchMethodsEditor'
import Row from './KevinHudRow'
import { iconUrl } from '../media'
import Icon from './Icon'

interface LinkedLaunchViewProps {
  linkedLaunches: LinkedLaunch[]
  apps: AppEntry[]
  /** An entry to open expanded (jumped to from the per-app module settings). */
  initialExpandedId?: string | null
  onBack: () => void
  onAdd: () => void
  onUpdate: (entry: LinkedLaunch) => void
  onRemove: (id: string) => void
  onReorder: (ids: string[]) => void
  onSetAppLinked: (appId: string, ids: string[], defaultId: string | null) => void
}

/**
 * 关联启动 — launcher-wide list of entries that each launch one script or
 * program. Each entry can be associated with several apps, so its shortcut is
 * available from those apps' home pages; the same relation is editable per app
 * in 模块管理 (both edit the same data).
 */
export default function LinkedLaunchView({
  linkedLaunches,
  apps,
  initialExpandedId,
  onBack,
  onAdd,
  onUpdate,
  onRemove,
  onReorder,
  onSetAppLinked
}: LinkedLaunchViewProps): ReactElement {
  const [expanded, setExpanded] = useState<string | null>(initialExpandedId ?? null)
  const pageRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!initialExpandedId) return
    setExpanded(initialExpandedId)
    const timer = window.setTimeout(() => {
      const page = pageRef.current
      const el = page?.querySelector<HTMLElement>(`[data-ll-id="${CSS.escape(initialExpandedId)}"]`)
      if (page && el) {
        const top =
          el.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop - 80
        page.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      }
    }, 80)
    return () => window.clearTimeout(timer)
  }, [initialExpandedId])

  // Local editing buffer per entry (so typing is not fought by the round-trip).
  const [drafts, setDrafts] = useState<Record<string, LinkedLaunch>>({})
  useEffect(() => {
    setDrafts((prev) => {
      const next = { ...prev }
      for (const item of linkedLaunches) if (!next[item.id]) next[item.id] = item
      return next
    })
  }, [linkedLaunches])

  const draftOf = (item: LinkedLaunch): LinkedLaunch => drafts[item.id] ?? item

  const patch = (item: LinkedLaunch, changes: Partial<LinkedLaunch>): void => {
    const next = { ...draftOf(item), ...changes }
    setDrafts((prev) => ({ ...prev, [item.id]: next }))
    onUpdate(next)
  }

  const counts = useMemo(() => {
    const byLaunch = new Map<string, number>()
    for (const app of apps) {
      for (const id of new Set(app.linkedLaunchIds)) byLaunch.set(id, (byLaunch.get(id) ?? 0) + 1)
    }
    return byLaunch
  }, [apps])

  const toggleApp = (chain: LinkedLaunch, appId: string, on: boolean): void => {
    const app = apps.find((a) => a.id === appId)
    if (!app) return
    const current = app.linkedLaunchIds ?? []
    const ids = on ? [...current, chain.id] : current.filter((x) => x !== chain.id)
    const defaultId =
      app.defaultLinkedLaunchId && ids.includes(app.defaultLinkedLaunchId)
        ? app.defaultLinkedLaunchId
        : (ids[0] ?? null)
    onSetAppLinked(appId, ids, defaultId)
  }

  return (
    <div className="page linked-page" ref={pageRef}>
      <div className="page-header">
        <div>
          <h1 className="page-title">关联启动</h1>
          <p className="page-subtitle">在多个应用的主页共用同一个启动入口</p>
        </div>
        <div className="page-actions">
          <button className="btn primary" onClick={onAdd}>
            <Icon name="plus" size={16} />新增关联启动
          </button>
          <button className="btn ghost page-back" onClick={onBack}>
            <Icon name="chevronLeft" size={16} />
            返回主页
          </button>
        </div>
      </div>

      <div className="page-body">
        <div className="settings">
          {linkedLaunches.length === 0 ? (
            <div className="empty">
              <span className="empty-icon"><Icon name="link" size={26} /></span>
              <div className="empty-title">还没有关联启动</div>
              <p>用「新增关联启动」添加常用程序、脚本或快捷方式，再选择要显示入口的应用。</p>
            </div>
          ) : (
            <Sortable
              items={linkedLaunches}
              getKey={(item) => item.id}
              onReorder={onReorder}
              renderItem={(item, _index, handle) => {
                const draft = draftOf(item)
                const open = expanded === item.id
                const target = draft.targetPath.split(/[\\/]/).pop()
                return (
                  <div className="ll-card" data-ll-id={item.id}>
                    <Collapse
                      open={open}
                      header={
                        <div className="ll-head">
                          <SortableGrip handle={handle} size={18} />
                          <div className="ll-identity">
                            <InlineEdit
                              ariaLabel="关联启动名称"
                              className="ll-name"
                              value={draft.name}
                              placeholder="名称，例如：全部启动"
                              onCommit={(v) => patch(item, { name: v })}
                            />
                            <div className="ll-meta" title={draft.targetPath || undefined}>
                              <span>{target || '未选择启动文件'}</span>
                              <span>已关联 {counts.get(item.id) ?? 0} 个应用</span>
                            </div>
                          </div>
                          <button
                            className={`btn sm ghost module-caret${open ? ' open' : ''}`}
                            title="更多设置"
                            aria-label={`更多设置「${draft.name || '未命名'}」`}
                            aria-expanded={open}
                            onClick={() => setExpanded(open ? null : item.id)}
                          >
                            <Icon name="chevronDown" size={16} />
                          </button>
                          <button className="btn sm danger" aria-label={`删除关联启动「${draft.name || '未命名'}」`} onClick={() => onRemove(item.id)}>
                            删除
                          </button>
                        </div>
                      }
                    >
                      {() => (
                        <div className="settings">
                          {renderLaunchFields(draft, changes => patch(item, changes))}
                          <Row name="在游戏栏显示" desc="在主页顶部的游戏栏下方显示快捷按钮">
                            <Switch
                              checked={draft.showInGamesRow}
                              label="显示"
                              onChange={(value) => patch(item, { showInGamesRow: value })}
                            />
                          </Row>
                          <div className="check-group-title">显示在哪些应用</div>
                          <div className="ll-apps">
                            {apps.map((app) => {
                              const icon = iconUrl(app.iconFile)
                              return (
                                <Checkbox
                                  key={app.id}
                                  checked={app.linkedLaunchIds?.includes(item.id) ?? false}
                                  onChange={(on) => toggleApp(item, app.id, on)}
                                  title={app.name}
                                  label={
                                    <>
                                      {icon && <img src={icon} alt="" loading="lazy" draggable={false} />}
                                      <span>{app.name}</span>
                                    </>
                                  }
                                />
                              )
                            })}
                            {apps.length === 0 && <span className="hint">还没有可以关联的应用</span>}
                          </div>
                        </div>
                      )}
                    </Collapse>
                  </div>
                )
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
