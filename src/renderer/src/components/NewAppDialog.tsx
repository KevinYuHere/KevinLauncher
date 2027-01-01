import { useRef, useState, type ReactElement } from 'react'
import { useOpenOrigin } from './useOpenOrigin'
import { useDialogFocus } from './useDialogFocus'
import type { AddonDescriptor, AddonId, LaunchMethod, NewAppEntry } from '@shared/types'
import { dataErrorDetails } from '@shared/dataErrors'
import Select from './Select'
import IconPicker from './IconPicker'
import Icon from './Icon'
import LaunchMethodsEditor from './LaunchMethodsEditor'
import InlineEdit from './InlineEdit'
import PathField from './PathField'
import { discoveredGameToNewApp, normalizeGamePath } from '@shared/gameDiscovery'
import { useInstalledGameSuggestions } from './useInstalledGameSuggestions'

interface NewAppDialogProps {
  addons: AddonDescriptor[]
  onClose: () => void
  onSubmit: (input: NewAppEntry, iconDataUrl: string | null) => Promise<void>
  pickIconCropped: () => Promise<{ dataUrl: string; sourcePath: string } | null>
}

const newMethod = (index: number): LaunchMethod => ({
  id: `m-${Date.now()}-${index}`,
  name: index === 0 ? '默认' : `启动方式 ${index + 1}`,
  targetPath: '',
  arguments: '',
  workingDirectory: '',
  runAsAdmin: true
})

/**
 * Add-app dialog. The launch-method section reuses the exact same editor as the
 * launch-button settings (`LaunchMethodsEditor`); the icon picker is shared with
 * the settings pages. Launch methods may all be left blank and configured later.
 */
export default function NewAppDialog({
  addons,
  onClose,
  onSubmit,
  pickIconCropped
}: NewAppDialogProps): ReactElement {
  const [manualName, setName] = useState<string | null>(null)
  const [addonId, setAddonId] = useState<AddonId | ''>('')
  const [firstMethod] = useState(() => newMethod(0))
  const [methodList, setMethods] = useState<LaunchMethod[]>([firstMethod])
  const [overrides, setOverrides] = useState<Partial<LaunchMethod>>({})
  const [defaultId, setDefaultId] = useState(firstMethod.id)
  const [manualGame, setManualGame] = useState<string | null>(null)
  const [manualScreenshot, setManualScreenshot] = useState<string | null>(null)
  const [choice, setChoice] = useState('')
  const search = useInstalledGameSuggestions(addonId)
  const candidates = search.result?.candidates ?? []
  const candidate = candidates.find(item => item.installDirectory === choice) ?? (candidates.length === 1 ? candidates[0] : undefined)
  const suggestion = candidate && discoveredGameToNewApp(candidate, { gameDirectory: manualGame })
  const gameDirectory = manualGame ?? suggestion?.gameDirectory ?? ''
  const useScreenshot = manualScreenshot === null && !!candidate?.suggestedScreenshotDirectory &&
    normalizeGamePath(gameDirectory) === normalizeGamePath(candidate.installDirectory)
  const screenshotDirectory = manualScreenshot ?? (useScreenshot ? candidate!.suggestedScreenshotDirectory! : '')
  const name = manualName ?? suggestion?.name ?? ''
  const methods = methodList.map(method => method.id === firstMethod.id
    ? { ...firstMethod, ...suggestion?.launchMethods[0], ...overrides } : method)
  const [iconDataUrl, setIconDataUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  useOpenOrigin(modalRef)

  const requestClose = (): void => {
    if (closing || busy) return
    setClosing(true)
    window.setTimeout(onClose, 180)
  }
  useDialogFocus(modalRef, true, busy ? undefined : requestClose)

  const pickIcon = async (): Promise<void> => {
    const picked = await pickIconCropped()
    if (picked) setIconDataUrl(picked.dataUrl)
  }

  const submit = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if (candidate?.requiresGameDirectory && manualGame && !suggestion?.gameDirectory) {
        throw new Error('请选择实际游戏目录，IDV Login 工具目录不能用于游戏计时')
      }
      const ordered = [
        ...methods.filter((m) => m.id === defaultId),
        ...methods.filter((m) => m.id !== defaultId)
      ]
      const list = ordered.length > 0 ? ordered : [newMethod(0)]
      await onSubmit(
        {
          name: name.trim() || '未命名应用',
          addonId: addonId === '' ? null : addonId,
          ...(addonId && {
            gameDirectory: gameDirectory || null,
            ...(useScreenshot ? { useSuggestedScreenshotDirectory: true } : { screenshotDirectory: screenshotDirectory || null }),
            ...(suggestion ? { monitorProcessNames: candidate?.requiresGameDirectory && !gameDirectory ? [] : suggestion.monitorProcessNames } : {})
          }),
          launchMethods: list.map((m, index) => ({
            name: m.name.trim() || (index === 0 ? '默认' : `启动方式 ${index + 1}`),
            targetPath: m.targetPath.trim(),
            arguments: m.arguments,
            workingDirectory: m.workingDirectory.trim(),
            runAsAdmin: m.runAsAdmin
          }))
        },
        iconDataUrl
      )
    } catch (err) {
      const detail = dataErrorDetails(err)?.message ??
        (err instanceof Error ? err.message : String(err))
      setError(`添加应用失败：${detail}`)
      setBusy(false)
    }
  }

  return (
    <div className={`modal-mask${closing ? ' closing' : ''}`}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="添加应用"
        tabIndex={-1}
        className={`modal wallpaper-region${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <h2>添加应用</h2>
          <button className="modal-close" aria-label="关闭添加应用" onClick={requestClose}>
            <Icon name="close" size={20} />
          </button>
        </div>

        <div className="modal-body">
          <div className="settings">
            <div className="settings-group-title">基本信息</div>
            <IconPicker
              small
              src={iconDataUrl}
              label="应用图标"
              desc="可选图片，或从 exe / bat / lnk 提取图标；选好后可拖动、缩放并截取方形区域。"
              onPick={() => void pickIcon()}
              onClear={iconDataUrl ? () => setIconDataUrl(null) : undefined}
            />
            <div className="settings-row">
              <div className="settings-main">
                <div className="settings-name">显示名称</div>
                <div className="settings-desc">主页与列表中的应用名称</div>
              </div>
              <div className="settings-action">
                <InlineEdit ariaLabel="应用显示名称" value={name} placeholder="我的应用" onCommit={setName} />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-main">
                <div className="settings-name">绑定游戏模块</div>
                <div className="settings-desc">可选。绑定后可查看对应游戏的更新、抽卡记录等模块功能</div>
              </div>
              <div className="settings-action">
                <Select
                  ariaLabel="绑定游戏模块"
                  value={addonId}
                  placeholder="（不绑定，普通应用）"
                  options={[
                    { value: '', label: '（不绑定，普通应用）' },
                    ...addons.map((a) => ({ value: a.id as string, label: a.name }))
                  ]}
                  onChange={(value) => {
                    if (value === addonId) return
                    setChoice('')
                    setAddonId(value as AddonId | '')
                  }}
                />
              </div>
            </div>
            {addonId && <>
              <div className="settings-row discovery-lookup">
                <div className="settings-main">
                  <div className="settings-name">已安装的游戏</div>
                  <div className="settings-desc" role="status">{search.result?.message || '正在核对 Windows 安装记录和常见位置…'}</div>
                  {candidate?.edition && <div className="settings-desc">{candidate.edition}</div>}
                  {candidate?.missingLauncher && <div className="settings-desc">{candidate.missingLauncher}</div>}
                </div>
                <div className="settings-action">
                  {search.result && !search.result.searching && <>
                    <button className="btn sm" onClick={() => search.scan('quick')}>快速刷新</button>
                    <button className="btn sm" title="遍历本机磁盘，查找未登记或已移动的副本"
                      onClick={() => search.scan('deep')}>深度查找</button>
                  </>}
                  {search.result?.searching && search.result.mode === 'deep' &&
                    <button className="btn sm" onClick={search.cancelDeep}>取消深度查找</button>}
                  {search.result?.mode !== 'manual' &&
                    <button className="btn sm ghost" onClick={search.useManual}>继续手动填写</button>}
                </div>
              </div>
              {candidates.length > 1 && <div className="settings-row">
                <div className="settings-main"><div className="settings-name">安装副本</div></div>
                <div className="settings-action">
                  <Select ariaLabel="安装副本" value={choice} placeholder="选择要绑定的安装目录"
                    options={candidates.map(item => ({ value:item.installDirectory,
                      label:[item.edition, item.installDirectory].filter(Boolean).join(' · ') }))}
                    onChange={setChoice}/>
                </div>
              </div>}
              <div className="settings-row">
                <div className="settings-main"><div className="settings-name">游戏安装目录</div></div>
                <div className="settings-action"><PathField value={gameDirectory} placeholder="选择游戏安装目录"
                  onPick={() => { void window.api.pickDirectory().then(path => { if (path) setManualGame(path) }) }}/>
                  {gameDirectory && <button className="btn sm ghost" onClick={() => setManualGame('')}>清除</button>}
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-main"><div className="settings-name">截图目录</div></div>
                <div className="settings-action"><PathField value={screenshotDirectory} placeholder="可选，选择截图目录"
                  onPick={() => { void window.api.pickDirectory().then(path => { if (path) setManualScreenshot(path) }) }}/>
                  {screenshotDirectory && <button className="btn sm ghost" onClick={() => setManualScreenshot('')}>清除</button>}
                </div>
              </div>
            </>}
          </div>

          <LaunchMethodsEditor
            variant="card"
            title="启动方式（可选）"
            methods={methods}
            defaultId={defaultId}
            onChange={(next, nextDefault) => {
              const before = methods.find(method => method.id === firstMethod.id)
              const after = next.find(method => method.id === firstMethod.id)
              if (before && after) {
                const changed: Partial<LaunchMethod> = {}
                for (const key of ['name','targetPath','arguments','workingDirectory'] as const) {
                  if (before[key] !== after[key]) changed[key] = after[key]
                }
                if (before.runAsAdmin !== after.runAsAdmin) changed.runAsAdmin = after.runAsAdmin
                setOverrides(current => ({ ...current, ...changed }))
              }
              setMethods(next)
              setDefaultId(nextDefault)
            }}
          />

          {error && <div className="error">{error}</div>}
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={requestClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()}
            disabled={busy || (candidates.length > 1 && !candidate)}>
            {busy ? '添加中…' : '添加应用'}
          </button>
        </div>
      </div>
    </div>
  )
}
