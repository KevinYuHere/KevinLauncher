import Checkbox from './Checkbox'
import GameDiscovery from './GameDiscovery'
import { hasGameProfiles } from '@shared/extensionGames'
import { useThemeLibrary } from '../theme/packRuntime'
import type { ReleaseOperation } from '@shared/upgradeMigration'
import Row from './KevinHudRow'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement
} from 'react'
import type {
  AddonDescriptor,
  AfterLaunchAction,
  AppEntry,
  AppSettingsPatch,
  CacheKind,
  AutoStartMode,
  CloseAction,
  LauncherSettings,
  LauncherBehaviorPatch,
  UpdateChannel,
  UsageReport
} from '@shared/types'
import { formatBytes } from '../format'
import { trialBuild } from '@shared/buildIdentity'
import Collapse from './Collapse'
import InlineEdit from './InlineEdit'
import Icon from './Icon'
import Segmented from './Segmented'
import Select from './Select'
import Switch from './Switch'


/** Project repository (shown in the "About" section). */
const REPO_URL = 'https://github.com/KevinYuHere/KevinLauncher'

/** Third-party libraries this launcher actually uses at runtime / build time. */
const USED_LIBRARIES: { name: string; note: string }[] = [
  { name: 'fflate、PostCSS、xmldom', note: '主题压缩包、样式表与矢量图读取' },
  { name: 'ONNX Runtime Web', note: 'MIT · 随启动器安装，在本机处理壁纸' },
  { name: 'SkyTNT Anime Segmentation、LaMa', note: '智能识别壁纸主体与精修背景' },
  { name: 'Electron 44', note: 'MIT · 应用运行环境（窗口、界面与安全桥接）' },
  { name: 'React 18 + ReactDOM', note: 'MIT · 界面构建与渲染' },
  { name: 'fzstd', note: 'MIT · 解压游戏更新数据（zstd）' },
  { name: '@electron-toolkit/preload、@electron-toolkit/utils', note: 'MIT · 窗口与后台通信工具' },
  { name: 'HDiffPatch（hpatchz.exe）', note: 'MIT · 应用游戏更新补丁（增量更新）' },
  { name: 'electron-vite、Vite、electron-builder', note: 'MIT · 开发、构建与打包' },
  { name: 'TypeScript、Vitest', note: 'Apache-2.0 / MIT · 类型检查与测试' }
]

/** Projects whose behaviour / protocol flow this launcher was modelled on. */
const REFERENCED_PROJECTS: { name: string; note: string; url: string }[] = [
  {
    name: 'Starward',
    note: 'MIT · 米家启动器功能布局与接口流程的重要参考',
    url: 'https://github.com/Scighost/Starward'
  },
  {
    name: 'HDiffPatch',
    note: 'MIT · 增量更新思路与补丁工具来源',
    url: 'https://github.com/sisong/HDiffPatch'
  }
]

// Storage groups describe what each existing command actually clears. Kept
// data is shown separately and can never become an input to Clean All.
const CACHE_GROUPS = [
  { kind: 'staging', name: '旧版本更新残留', action: '清理更新残留', disk: 'staleStaging' },
  { kind: 'thumbs', name: '图库缩略图', action: '清理缩略图', disk: 'legacyThumbs', memory: 'thumbnailMemory' },
  { kind: 'wallpaper', name: '壁纸处理缓存', action: '清理壁纸缓存', disk: 'wallpaperDisk', memory: 'wallpaperMemory' },
  { kind: 'logs', name: '启动器日志', action: '清理日志', disk: 'logs' },
  { kind: 'models', name: '旧版壁纸模型', action: '清理旧版模型缓存', disk: 'models' }
] as const
const RETAINED_GROUPS = [
  ['未完成的更新', 'retainedStaging'], ['游戏更新缓存', 'gameCache'],
  ['壁纸与图标文件', 'media'], ['更新备份与恢复文件', 'recovery']
] as const
interface SettingsViewProps {
  upgradeDiscovery?: ReleaseOperation
  entry: AppEntry | null
  addons: AddonDescriptor[]
  onBack: () => void
  /** Merge a partial change into the app (name / addon / dirs / monitors …). */
  onPatchEntry: (patch: AppSettingsPatch) => void
  onRemove: (includePhotos: boolean) => void
  onOpenHub?: (page: 'archive' | 'daily' | 'downloads') => void
  /** Jump to a module's settings section (auto-expanded). */
  onOpenModuleSettings: (section: 'launch') => void
  launcher: LauncherSettings
  version: string
  onSetBehavior: (patch: LauncherBehaviorPatch) => void
  onExportData: (includeThemes?: boolean) => void
  onImportData: () => void
  /** Current data directory (config, playtime, gacha, icons …). */
  dataDir: string
  onChangeDataDir: () => void
  /** Disk usage of the cleanable caches. */
  usage: UsageReport | null
  cleaningUsage: boolean
  onCleanUsage: (kinds: CacheKind[]) => void
  /** Manually check GitHub Releases for a newer launcher version. */
  onCheckUpdate: () => void
  incompleteHost?: boolean
  completingHost?: boolean
  onCompleteHost?: () => void
  checkingUpdate: boolean
  /** Result hint of the last manual check (empty until one ran). */
  updateCheckText: string
  /** Copy the launcher logs to a directory the user chooses. */
  onExportLogs: () => void
}

export default function SettingsView({
  upgradeDiscovery,
  entry,
  addons,
  onBack,
  onPatchEntry,
  onRemove, onOpenHub,
  onOpenModuleSettings,
  launcher,
  version,
  onSetBehavior,
  onExportData,
  onImportData,
  dataDir,
  onChangeDataDir,
  usage,
  cleaningUsage,
  onCleanUsage,
  onCheckUpdate,
  incompleteHost, completingHost, onCompleteHost,
  checkingUpdate,
  updateCheckText,
  onExportLogs
}: SettingsViewProps): ReactElement {
  const library = useThemeLibrary()
  const [selectedTab, setTab] = useState<'game' | 'launcher'>(entry ? 'game' : 'launcher')
  const [backupPhotos, setBackupPhotos] = useState(false)
  useEffect(() => setBackupPhotos(false), [entry?.id])
  const tab = entry ? selectedTab : 'launcher'
  const [dir, setDir] = useState(1)
  const [exportThemes, setExportThemes] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const pickDir = async (kind: 'game' | 'shot'): Promise<void> => {
    const path = await window.api.pickDirectory()
    if (!path) return
    onPatchEntry(kind === 'game' ? { gameDirectory: path } : { screenshotDirectory: path })
  }
  const tabPanelRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const tabAnimMounted = useRef(false)

  const switchTab = (next: 'game' | 'launcher'): void => {
    if (next === tab) return
    setDir(next === 'launcher' ? 1 : -1)
    setTab(next)
  }

  // Slide the panel on tab change — the same translate-only transition the top
  // views use. Not `opacity`, which would make the glass card (backdrop-filter)
  // flash; a stable element also avoids the layout drift seen after repeat use.
  useEffect(() => {
    const el = tabPanelRef.current
    if (!el) return
    if (!tabAnimMounted.current) {
      tabAnimMounted.current = true
      return
    }
    el.classList.remove('tab-anim-run')
    void el.offsetWidth
    el.classList.add('tab-anim-run')
    pageRef.current?.scrollTo({ top: 0 })
  }, [tab])

  const afterLaunchDesc: Record<AfterLaunchAction, string> = {
    none: '应用打开后，启动器保持现状',
    minimize: '启动器最小化到任务栏，应用继续运行',
    tray: '启动器收进系统托盘，点击托盘图标可恢复',
    close: '关闭启动器窗口（按上方关闭按钮的设置处理）'
  }

  const autoStartDesc: Record<AutoStartMode, string> = {
    off: '不随 Windows 启动',
    window: '登录 Windows 后自动打开启动器窗口',
    tray: '登录后静默启动到系统托盘，不显示窗口'
  }
  const sizeOf = (field: keyof UsageReport): string => {
    const bytes = usage?.[field]
    return bytes == null ? '—' : formatBytes(bytes)
  }

  return (
    <div className="page" ref={pageRef}>
      <div className="page-header">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-subtitle">{tab === 'game' && entry ? `应用 · ${entry.name}` : '启动器本体'}</p>
        </div>
        <div className="page-actions">
          {entry && <Segmented
            variant="tab"
            value={tab}
            onChange={(value) => switchTab(value as 'game' | 'launcher')}
            options={[
              { value: 'game', label: '应用设置' },
              { value: 'launcher', label: '启动器设置' }
            ]}
          />}
          <button className="btn ghost page-back" onClick={onBack}>
            <Icon name="chevronLeft" size={16} />返回主页
          </button>
        </div>
      </div>
      <div className="page-body">
        <div
          ref={tabPanelRef}
          className="tab-panel"
          style={{ '--tab-x': `${dir * 26}px` } as CSSProperties}
        >
          {tab === 'game' && entry ? (
            <div className="settings">
              <div className="settings-group-title">基本信息</div>
              <Row
                name="显示名称"
                desc="主页与列表中的应用名称"
                action={
                  <InlineEdit
                    ariaLabel="应用显示名称"
                    value={entry.name}
                    placeholder="我的应用"
                    onCommit={(value) => onPatchEntry({ name: value })}
                  />
                }
              />
              <Row
                name="绑定游戏模块"
                desc={addons.find((a) => a.id === entry.addonId)?.name ?? '未绑定（普通应用）'}
                action={
                  <Select
                    ariaLabel="当前应用绑定的游戏模块"
                    value={entry.addonId ?? ''}
                    options={[
                      { value: '', label: '（不绑定）' },
                      ...addons.map((a) => ({ value: a.id as string, label: a.name }))
                    ]}
                    onChange={(value) =>
                      onPatchEntry({
                        addonId: value === '' ? null : (value as AddonDescriptor['id'])
                      })
                    }
                  />
                }
              />
              <Row
                name="启动方式"
                desc="在「高级功能 → 模块管理」选择启动文件、填写参数，也可以设置默认启动方式和管理员权限。"
                action={
                  <button className="btn sm" onClick={() => onOpenModuleSettings('launch')}>
                    设置启动方式
                  </button>
                }
              />
              <Collapse
                open={advancedOpen}
                header={
                  <Row
                    name="高级设置"
                    desc={advancedOpen ? '收起高级选项' : '游戏目录、截图目录与进程跟踪'}
                    action={
                      <button
                        className={`btn sm ghost module-caret${advancedOpen ? ' open' : ''}`}
                        title={advancedOpen ? '收起高级设置' : '展开高级设置'}
                        aria-label={advancedOpen ? '收起高级设置' : '展开高级设置'}
                        aria-expanded={advancedOpen}
                        onClick={() => setAdvancedOpen((v) => !v)}
                      >
                        <Icon name="chevronDown" size={16} />
                      </button>
                    }
                  />
                }
              >
                  {entry.addonId != null && (
                    <Row
                      name="游戏目录"
                      desc={entry.gameDirectory ?? '未设置（更新检测、预下载等游戏功能需要）'}
                      action={
                        <div className="media-row" style={{ gap: 8 }}>
                          <button className="btn sm" onClick={() => void pickDir('game')}>
                            选择目录…
                          </button>
                          {entry.gameDirectory && (
                            <button
                              className="btn sm ghost"
                              onClick={() => onPatchEntry({ gameDirectory: null })}
                            >
                              清除目录
                            </button>
                          )}
                        </div>
                      }
                    />
                  )}
                  <Row
                    name="截图目录"
                    desc={entry.screenshotDirectory ?? '未设置（图库会读取这里的截图）'}
                    action={
                      <div className="media-row" style={{ gap: 8 }}>
                        <button className="btn sm" onClick={() => void pickDir('shot')}>
                          选择目录…
                        </button>
                        {entry.screenshotDirectory && (
                          <button
                            className="btn sm ghost"
                            onClick={() => onPatchEntry({ screenshotDirectory: null })}
                          >
                            清除目录
                          </button>
                        )}
                      </div>
                    }
                  />
                  <Row
                    name="跟踪进程名"
                    desc="一般不用填写。用脚本或快捷方式启动时，填写游戏目录内实际运行的进程名，启动器才能确认游戏已运行；多个用英文逗号分隔"
                    action={
                      <InlineEdit
                        ariaLabel="跟踪进程名"
                        className="wide"
                        value={entry.monitorProcessNames.join(', ')}
                        placeholder="例如：YuanShen.exe"
                        onCommit={(v) =>
                          onPatchEntry({
                            monitorProcessNames: v
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean)
                          })
                        }
                      />
                    }
                  />
              </Collapse>

              <div className="settings-group-title">游戏档案馆</div>
              {entry?.screenshotDirectory && <Row name="归档时备份图库照片"
                desc="复制图库最近 3000 张照片到启动器数据目录，保留原图。关闭时只保留原路径。"
                action={<Switch checked={backupPhotos} onChange={setBackupPhotos} title="备份图库照片" />} />}
              <Row
                name="移除并归档"
                desc="保留图标、壁纸、时长和抽卡记录，可从启动器设置中的档案馆恢复。"
                action={
                  <button className="btn sm danger" onClick={() => onRemove(backupPhotos)}>
                    从启动器移除
                  </button>
                }
              />
            </div>
          ) : (
            <div className="settings">
              {((upgradeDiscovery && !upgradeDiscovery.reviewed) || hasGameProfiles(library)) && <GameDiscovery upgrade={upgradeDiscovery}/>}
              <div className="settings-group-title">启动器功能</div>
              <Row name="日常中心" desc="在应用栏显示独立的日常入口，按游戏和账号整理每日目标与体力。"
                action={<div className="page-actions">{launcher.dailyCenter && <button className="btn sm" onClick={() => onOpenHub?.('daily')}>打开</button>}
                  <Switch checked={!!launcher.dailyCenter} title="日常中心" onChange={dailyCenter => onSetBehavior({dailyCenter})} /></div>} />
              <Row name="动态主页" desc="在应用信息卡中显示当前版本、时段、更新状态与近期游玩趋势。"
                action={<Switch checked={!!launcher.dynamicHome} title="动态主页" onChange={dynamicHome => onSetBehavior({dynamicHome})} />} />
              <Row name="游戏档案馆" desc="查看已归档的记录、图库和纪念票根，或恢复应用。"
                action={<button className="btn sm" onClick={() => onOpenHub?.('archive')}>打开档案馆</button>} />
              <Row name="更新中心" desc="统一安排多个游戏的更新与预下载。"
                action={<button className="btn sm" onClick={() => onOpenHub?.('downloads')}>管理更新</button>} />
              <div className="settings-group-title">启动行为</div>
              <Row
                name="点击窗口关闭按钮（×）"
                desc={
                  launcher.closeAction === 'tray'
                    ? '隐藏到系统托盘，点击托盘图标可重新打开'
                    : '退出启动器'
                }
                action={
                  <Segmented
                    value={launcher.closeAction}
                    onChange={(value) => onSetBehavior({ closeAction: value as CloseAction })}
                    options={[
                      { value: 'close', label: '退出启动器' },
                      { value: 'tray', label: '隐藏到托盘' }
                    ]}
                  />
                }
              />

              <Row
                name="启动应用后"
                desc={afterLaunchDesc[launcher.afterLaunch]}
                action={
                  <Segmented
                    value={launcher.afterLaunch}
                    onChange={(value) => onSetBehavior({ afterLaunch: value as AfterLaunchAction })}
                    options={[
                      { value: 'none', label: '无操作' },
                      { value: 'minimize', label: '最小化' },
                      { value: 'tray', label: '隐藏到托盘' },
                      { value: 'close', label: '关闭窗口' }
                    ]}
                  />
                }
              />

              <Row
                name="开机自启"
                desc={autoStartDesc[launcher.autoStart]}
                action={
                  <Segmented
                    value={launcher.autoStart}
                    onChange={(value) => onSetBehavior({ autoStart: value as AutoStartMode })}
                    options={[
                      { value: 'off', label: '关闭' },
                      { value: 'window', label: '打开窗口' },
                      { value: 'tray', label: '托盘启动' }
                    ]}
                  />
                }
              />

              <div className="settings-group-title">数据</div>
              <Row
                name="备份与恢复"
                desc="备份或恢复应用、启动器设置、使用时长、抽卡记录、图标与壁纸；不含游戏本体、缓存和日志"
                action={
                  <div className="media-row" style={{ gap: 8 }}>
                    <Checkbox label="包含已安装扩展包" checked={exportThemes} onChange={setExportThemes} />
                    <button className="btn sm" onClick={()=>onExportData(exportThemes)}>
                      导出备份
                    </button>
                    <button className="btn sm" onClick={onImportData}>
                      导入备份
                    </button>
                  </div>
                }
              />

              <Row
                name="数据目录"
                desc={dataDir ? `当前位置：${dataDir}` : '正在读取…'}
                action={
                  <button className="btn sm" onClick={onChangeDataDir}>
                    迁移…
                  </button>
                }
              />

              <div className="settings-section storage-section">
                <div className="settings-section-title">存储与清理</div>
                <div className="storage-list">
                  {CACHE_GROUPS.map(group => (
                    <div className="storage-row" key={group.kind}>
                      <span className="about-key">{group.name}</span>
                      <div className="storage-sizes">
                        {'memory' in group && (
                          <span className="usage-value"><small>内存</small> {sizeOf(group.memory)}</span>
                        )}
                        <span className="usage-value"><small>磁盘</small> {sizeOf(group.disk)}</span>
                      </div>
                      <button className="btn sm" disabled={cleaningUsage} onClick={() => onCleanUsage([group.kind])}>
                        {group.action}
                      </button>
                    </div>
                  ))}
                </div>
                <div className="about-line storage-summary">
                  <span className="hint">全部清理仅处理以上五项。未完成的更新仍可续传。</span>
                  <button className="btn sm ghost" disabled={cleaningUsage}
                    onClick={() => onCleanUsage(CACHE_GROUPS.map(group => group.kind))}>全部清理</button>
                </div>
                <div className="storage-kept">
                  <div className="settings-name">以下内容会保留</div>
                  {RETAINED_GROUPS.map(([name, field]) => (
                    <div className="about-line" key={field}>
                      <span className="about-key">{name}</span>
                      <span className="usage-value">{sizeOf(field)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="settings-group-title">更新与帮助</div>
              {incompleteHost && <Row name="补齐内置壁纸资源"
                desc="可下载当前版本的完整安装包覆盖安装，也可以直接运行本地完整安装包。"
                action={<button className="btn sm" disabled={completingHost} onClick={onCompleteHost}>完成本次安装</button>}/>}
              <Row
                name="检查更新"
                desc={updateCheckText || (trialBuild ? '检查本地测试版更新' : '检查是否有新的启动器版本')}
                action={
                  <button className="btn sm" disabled={checkingUpdate} onClick={onCheckUpdate}>
                    {checkingUpdate ? '检查中…' : '检查更新'}
                  </button>
                }
              />

              <Row name="当前版本" desc={version} />
              <Row
                name="更新通道"
                desc={
                  launcher.updateChannel === 'beta'
                    ? '接收新的 Beta 和更高的正式版，按版本号取最高；切回正式版不会回退已安装的版本。'
                    : '只接收版本号更高的正式版；从测试版切回不会回退已安装的版本。'
                }
                action={
                  <Segmented
                    value={launcher.updateChannel}
                    onChange={(value) => onSetBehavior({ updateChannel: value as UpdateChannel })}
                    options={[
                      { value: 'stable', label: '正式版' },
                      { value: 'beta', label: '测试版' }
                    ]}
                  />
                }
              />

              <Row
                name="下载限速"
                desc={
                  launcher.downloadLimitMbps > 0
                    ? `游戏更新、预下载和启动器更新共用 ${launcher.downloadLimitMbps} MB/s 的上限`
                    : '设置游戏更新、预下载和启动器更新的下载速度上限（MB/s）；填 0 表示不限速'
                }
                action={
                  <InlineEdit
                    ariaLabel="下载速度上限（MB/s）"
                    className="wide"
                    value={String(launcher.downloadLimitMbps)}
                    placeholder="0（不限速）"
                    onCommit={(v) =>
                      onSetBehavior({
                        downloadLimitMbps: Math.max(0, Math.min(10240, parseInt(v, 10) || 0))
                      })
                    }
                  />
                }
              />
              <Row
                name="导出日志"
                desc="把运行日志复制到你选择的目录，便于反馈问题"
                action={
                  <button className="btn sm" onClick={onExportLogs}>
                    导出日志
                  </button>
                }
              />

              <div className="settings-section about-section">
                <div className="settings-section-title">关于 · 开源与致谢</div>

                <div className="about-line">
                  <span className="about-key">项目仓库</span>
                  <button
                    className="about-link"
                    onClick={() => void window.api.openExternal(REPO_URL)}
                  >
                    <Icon name="link" size={14} />{REPO_URL.replace(/^https?:\/\//, '')}
                  </button>
                </div>

                <div className="about-line column">
                  <span className="about-key">使用的第三方库</span>
                  <div className="about-deps">
                    {USED_LIBRARIES.map((dep) => (
                      <div className="about-dep" key={dep.name}>
                        <span>{dep.name}</span>
                        <em>{dep.note}</em>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="about-line column">
                  <span className="about-key">参考的第三方项目</span>
                  <div className="about-deps">
                    {REFERENCED_PROJECTS.map((project) => (
                      <div className="about-dep" key={project.name}>
                        <span>{project.name}</span>
                        <em>{project.note}</em>
                        <button
                          className="about-link"
                          title={project.url}
                          onClick={() => void window.api.openExternal(project.url)}
                        >
                          <Icon name="link" size={14} />{project.url.replace(/^https?:\/\//, '')}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <p className="about-disclaimer">
                  本项目为非官方第三方启动器，与 miHoYo / HoYoverse / Hypergryph
                  及其关联公司无任何关系；所有游戏名称、图标与素材归各自权利人所有。使用本工具可能违反游戏用户协议，请自行承担风险。
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
