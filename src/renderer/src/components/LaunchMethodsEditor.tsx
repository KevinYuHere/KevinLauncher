import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { type LaunchMethod } from '@shared/types'
import { dataErrorDetails } from '@shared/dataErrors'
import Sortable, { type SortableHandle } from './Sortable'
import Icon from './Icon'
import SortableGrip from './SortableGrip'
import Select from './Select'
import Switch from './Switch'
import InlineEdit from './InlineEdit'
import PathField from './PathField'
import Row from './KevinHudRow'
import { confirm } from './confirm'
import { showToast } from './toast'

interface LaunchMethodsEditorProps {
  methods: LaunchMethod[]
  defaultId: string
  onChange: (methods: LaunchMethod[], defaultId: string) => Promise<void> | void
  /** Optional section title rendered as the first row of the card. */
  title?: string
  /**
   * `drawer` = the module-manager layout (method cards with a grip header);
   * `card` = a flatter layout tailored to the add-app dialog's card.
   */
  variant?: 'drawer' | 'card'
}

/** The same fields are used for an app method and a launcher-wide shortcut.
 * The caller owns draft lifetime, ordering and persistence. */
export function renderLaunchFields(method: LaunchMethod, patch: (changes: Partial<LaunchMethod>) => void): ReactElement {
  const pick = async (field: 'targetPath' | 'workingDirectory'): Promise<void> => {
    const path = field === 'targetPath' ? await window.api.pickExecutable() : await window.api.pickDirectory()
    if (path) patch({ [field]: path })
  }

  return (
    <>
      <Row name="启动文件" desc="支持 exe、bat、cmd、ps1 和 lnk 文件">
        <PathField value={method.targetPath} placeholder="点击选择文件" onPick={() => void pick('targetPath')} />
      </Row>
      <Row name="启动参数" desc="按需填写，含空格的参数请加引号">
        <InlineEdit ariaLabel="启动参数" value={method.arguments} placeholder="无" onCommit={(value) => patch({ arguments: value })} />
      </Row>
      <Row name="工作目录" desc="留空时使用启动文件所在目录">
        <PathField value={method.workingDirectory} placeholder="点击选择目录" onPick={() => void pick('workingDirectory')} />
      </Row>
      <Row name="管理员身份运行" desc="启动时请求管理员权限。仅在程序需要更改受保护的系统设置或文件时开启。">
        <Switch checked={method.runAsAdmin} label="管理员" onChange={(value) => patch({ runAsAdmin: value })} />
      </Row>
    </>
  )
}

/**
 * The launch-method editor. Owns its list locally (edits show immediately) and
 * propagates every change up. The default method is pinned first (not
 * draggable); the others are drag-sortable and numbered #1…
 */
export default function LaunchMethodsEditor({
  methods: initialMethods,
  defaultId: initialDefaultId,
  onChange,
  title,
  variant = 'drawer'
}: LaunchMethodsEditorProps): ReactElement {
  const [localMethods, setMethods] = useState<LaunchMethod[]>(initialMethods)
  const [localDefaultId, setDefaultId] = useState(initialDefaultId)
  const methods = variant === 'card' ? initialMethods : localMethods
  const defaultId = variant === 'card' ? initialDefaultId : localDefaultId
  const draft = useRef({ methods: initialMethods, defaultId: initialDefaultId })
  const saved = useRef(draft.current)
  const revision = useRef(0)
  const writes = useRef(Promise.resolve())
  const mounted = useRef(false)
  useLayoutEffect(() => {
    if (variant === 'card') draft.current = { methods: initialMethods, defaultId: initialDefaultId }
  }, [variant, initialMethods, initialDefaultId])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const def = methods.find((m) => m.id === defaultId) ?? methods[0] ?? null
  const others = def ? methods.filter((m) => m.id !== def.id) : methods

  const commit = (next: LaunchMethod[], nextDefault = draft.current.defaultId): void => {
    if (!mounted.current || next.length === 0) return
    const chosen = next.some((m) => m.id === nextDefault) ? nextDefault : next[0].id
    const defaultMethod = next.find((m) => m.id === chosen)!
    const ordered = [defaultMethod, ...next.filter((m) => m.id !== chosen)]
    draft.current = { methods: ordered, defaultId: chosen }
    if (variant === 'card') {
      void onChange(ordered, chosen)
      return
    }
    setMethods(ordered)
    setDefaultId(chosen)
    const generation = ++revision.current
    writes.current = writes.current.then(async () => {
      try {
        await onChange(ordered, chosen)
        saved.current = { methods: ordered, defaultId: chosen }
      } catch (error) {
        const detail = dataErrorDetails(error)?.message ??
          (error instanceof Error ? error.message : String(error))
        showToast(`启动方式保存失败：${detail}`)
        if (mounted.current && revision.current === generation) {
          draft.current = saved.current
          setMethods(saved.current.methods)
          setDefaultId(saved.current.defaultId)
        }
      }
    })
  }

  const patch = (id: string, changes: Partial<LaunchMethod>): void => {
    if (!draft.current.methods.some((method) => method.id === id)) return
    commit(draft.current.methods.map((m) => (m.id === id ? { ...m, ...changes } : m)))
  }

  const remove = async (id: string): Promise<void> => {
    if (!(await confirm('确定删除这个启动方式吗？删除后，这个启动入口会从列表消失，应用和磁盘文件不受影响。'))) return
    commit(draft.current.methods.filter((m) => m.id !== id))
  }

  const renderMethod = (method: LaunchMethod, index?: number, handle?: SortableHandle): ReactElement => {
    const identity = (
      <>
        {handle && <SortableGrip handle={handle} />}
        {index === undefined ? (
          <span className="method-index" role="img" aria-label="默认启动方式" title="默认启动方式">
            <Icon name="gacha" size={15} />
          </span>
        ) : (
          <span className="method-index">#{index + 1}</span>
        )}
        <InlineEdit
          ariaLabel="启动方式名称"
          className="method-name"
          value={method.name}
          placeholder="名称"
          onCommit={name => patch(method.id, { name })}
        />
      </>
    )
    const removeButton = (
      <button
        type="button"
        className="btn sm danger"
        aria-label={`删除启动方式「${method.name || '未命名'}」`}
        disabled={methods.length <= 1}
        onClick={() => void remove(method.id)}
      >
        删除
      </button>
    )
    const drawer = variant === 'drawer'
    return (
      <div className={drawer ? `method-card${handle ? '' : ' method-card-pinned'}` : 'method-block'}>
        {drawer ? (
          <div className="method-card-head">{identity}{removeButton}</div>
        ) : (
          <div className="settings-row">
            <div className="settings-main">
              <div className="method-head-inline">{identity}</div>
            </div>
            <div className="settings-action">{removeButton}</div>
          </div>
        )}
        {renderLaunchFields(method, changes => patch(method.id, changes))}
      </div>
    )
  }

  const addButton = (
    <button
      type="button"
      className="btn sm"
      onClick={() =>
        commit([
          ...methods,
          {
            id: crypto.randomUUID(),
            name: `启动方式 ${methods.length + 1}`,
            targetPath: '',
            arguments: '',
            workingDirectory: '',
            runAsAdmin: true
          }
        ])
      }
    >
      添加启动方式
    </button>
  )

  return (
    <div className={`settings launch-editor launch-editor--${variant}`}>
      {title && <div className="settings-group-title">{title}</div>}
      <Row
        name="默认启动方式"
        desc={variant === 'card' ? '稍后可以在「高级功能 → 模块管理」中设置' : '点击启动按钮时使用，固定在列表首位'}
      >
        <Select
          ariaLabel="默认启动方式"
          value={defaultId}
          options={methods.map((m) => ({ value: m.id, label: m.name || '未命名' }))}
          onChange={(value) => commit(methods, value)}
        />
      </Row>
      {def && renderMethod(def)}
      <Sortable
        items={others}
        getKey={(m) => m.id}
        onReorder={(ids) => {
          const byId = new Map(others.map((m) => [m.id, m]))
          const ordered = ids.map((id) => byId.get(id)).filter((m): m is LaunchMethod => !!m)
          commit(def ? [def, ...ordered] : ordered)
        }}
        renderItem={renderMethod}
      />

      <Row name="更多启动方式" desc="为同一应用设置其他启动文件、参数或工作目录">{addButton}</Row>
    </div>
  )
}
