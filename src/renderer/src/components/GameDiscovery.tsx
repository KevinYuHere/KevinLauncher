import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { ReleaseOperation } from '@shared/upgradeMigration'
import type { BootDiscoveryState } from '@shared/bootDiscovery'
import {
  discoveredGameToNewApp,
  isGameDiscoveryCandidateAlreadyAdded,
  normalizeGamePath,
  type ReviewGameCandidate,
  type GameDiscoveryMode,
  type GameDiscoveryResult
} from '@shared/gameDiscovery'
import Checkbox from './Checkbox'
import { hasGameProfiles } from '@shared/extensionGames'
import { useThemeLibrary } from '../theme/packRuntime'
import { showToast } from './toast'

interface GameDiscoveryProps {
  upgrade?: ReleaseOperation
  /** Genuine first-use result; the same review flow as an upgrade lookup. */
  firstUse?: BootDiscoveryState
  /** Open the stored result as soon as it is available, without a second click. */
  autoOpen?: boolean
  /** Let the welcome page refresh its app list after the confirmed import. */
  onAdded?: () => void
}

const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^\[[A-Z_]+\]\s*/, '')

const candidateKey = (candidate: ReviewGameCandidate): string =>
  `${candidate.game}|${normalizeGamePath(candidate.installDirectory)}`

const sourceLabel = (source: ReviewGameCandidate['source']): string =>
  source === 'registry' ? '系统记录' : source === 'selected-folder' ? '所选目录' : source === 'third-party' ? '第三方启动器' : source === 'volume' ? '本机磁盘' : '常见位置'

const samePath = (left: string | undefined, right: string | undefined): boolean =>
  normalizeGamePath(left) !== '' && normalizeGamePath(left) === normalizeGamePath(right)

/**
 * User-triggered local game discovery card.
 *
 * Scanning is explicit (never on mount). Results are shown for review, each
 * candidate is checked separately, and the final confirmation checkbox gates
 * the existing `apps:add` command. This component never writes config itself.
 *
 * Identity V is discovered from its verified idv-login installation, but that
 * launcher directory is not the game. The user may optionally pick the real
 * game root containing `dwrg.exe`; only that root is used for process
 * monitoring. Adding, launching and updating the tool never require it, and the
 * default launch merely opens the idv-login UI.
 */
export default function GameDiscovery({ onAdded, upgrade, firstUse, autoOpen = false }: GameDiscoveryProps): ReactElement {
  const library = useThemeLibrary()
  const [manual, setResult] = useState<GameDiscoveryResult | null>(null)
  const [expanded,setExpanded] = useState(false)
  const firstUseReview: ReleaseOperation | undefined = firstUse ? {
    id: 'discover-games',
    phase: firstUse.phase === 'scanning' ? 'running'
      : firstUse.phase === 'failed' ? 'failed'
        : firstUse.phase === 'ready' ? 'done'
          : firstUse.phase === 'done' ? 'done'
            : firstUse.phase === 'skipped' ? 'done' : 'pending',
    attempts: 0,
    message: firstUse.message,
    result: firstUse.result ?? undefined,
    reviewed: firstUse.reviewed
  } : undefined
  const review = upgrade ?? firstUseReview
  const stored = review && !review.reviewed ? review : undefined
  const result = manual ?? (expanded ? stored?.result : null)
  const candidates: ReviewGameCandidate[] = [...(result?.candidates ?? []), ...(manual?.extensionCandidates ?? []).filter(candidate =>
    library && !library.safe && !library.choice.disabled.includes(candidate.owner) &&
    library.packs.some(pack => pack.manifest.id === candidate.owner))]
  const autoOpened = useRef(false)
  const request = useRef<{ id: string; mode: GameDiscoveryMode } | null>(null)
  const previousResult = useRef<GameDiscoveryResult | null>(null)
  const [progress,setProgress] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmed, setConfirmed] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [adding, setAdding] = useState(false)
  const [addedKeys, setAddedKeys] = useState<Set<string>>(new Set())
  const [gameDirectories, setGameDirectories] = useState<Record<string, string>>({})
  const [screenshotChoices, setScreenshotChoices] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  useEffect(() => {
    const off = window.api.onGameDiscoveryProgress((id,value) => {
      if (id !== request.current?.id) return
      setProgress(value.phase === 'quick' ? '正在核对 Windows 安装记录和常见位置' : `正在检查 ${value.root || '本机磁盘'}，已检查 ${value.directories} 个目录`)
      setResult({mode:request.current.mode,candidates:value.candidates,warnings:[],scannedAt:new Date().toISOString()})
    })
    return () => {
      off()
      if (request.current) void window.api.gameDiscoveryCancel(request.current.id).catch(console.error)
      request.current = null
    }
  },[])

  useEffect(() => {
    if (!autoOpen || autoOpened.current || manual || !stored?.result) return
    autoOpened.current = true
    setExpanded(true)
  }, [autoOpen, manual, stored?.result])

  const background = async (command: 'retry' | 'skip' | 'reviewed'): Promise<void> => {
    try {
      if (firstUse) {
        if (command === 'retry') await window.api.bootDiscoveryRetry()
        else if (command === 'skip') await window.api.bootDiscoverySkip()
        else await window.api.bootDiscoveryReview()
      } else {
        await window.api.upgradeMigrationAction('discover-games',command)
      }
    } catch (reason) { setError(errorText(reason)) }
  }

  const scan = async (mode: GameDiscoveryMode): Promise<void> => {
    if (request.current) return
    previousResult.current = manual
    setScanning(true)
    setError('')
    setScreenshotChoices({})
    setResult({mode, candidates:[], warnings:[], scannedAt:new Date().toISOString()})
    setSelected(new Set())
    setConfirmed(false)
    const id = crypto.randomUUID()
    request.current = {id, mode}
    setProgress('正在核对 Windows 安装记录和常见位置')
    try {
      const next = await window.api.gameDiscoveryScan({mode,requestId:id,refresh:true})
      if (request.current?.id !== id) return
      setResult(next)
    } catch (scanError) {
      if (request.current?.id !== id) return
      setResult(previousResult.current)
      const message = errorText(scanError)
      setError(`查找本机游戏失败：${message}`)
      showToast(`查找本机游戏失败：${message}`)
    } finally {
      if (request.current?.id === id) { request.current = null; setScanning(false) }
    }
  }

  const cancel = (): void => {
    if (request.current) {
      void window.api.gameDiscoveryCancel(request.current.id).catch(console.error)
      request.current = null
      setScanning(false)
      setResult(previousResult.current)
      setSelected(new Set())
      setConfirmed(false)
      return
    }
    setExpanded(false)
    setResult(null)
    setSelected(new Set())
    setConfirmed(false)
    setAddedKeys(new Set())
    setGameDirectories({})
    setScreenshotChoices({})
    setError('')
  }

  const chooseProfileRoot = async (): Promise<void> => {
    setAdding(true)
    try {
      const next = await window.api.chooseExtensionGameRoot()
      if (!next) return
      setError('')
      setResult(next)
      setSelected(new Set())
      setConfirmed(false)
      setScreenshotChoices({})
    } catch (reason) { setError(errorText(reason)) }
    finally { setAdding(false) }
  }

  const gameDirectoryFor = (candidate: ReviewGameCandidate): string =>
    (gameDirectories[candidateKey(candidate)] || candidate.suggestedGameDirectory || '').trim()

  const pickGameDirectory = async (candidate: ReviewGameCandidate): Promise<void> => {
    const picked = await window.api.pickDirectory()
    if (!picked) return
    const key = candidateKey(candidate)
    const install = normalizeGamePath(candidate.installDirectory)
    const game = normalizeGamePath(picked)
    if (!game) return
    if (game.startsWith('\\\\') || /^[a-z]:$/.test(game)) {
      showToast('请选择本机包含 dwrg.exe 的游戏根目录')
      return
    }
    if (game === install || game.startsWith(`${install}\\`) || install.startsWith(`${game}\\`)) {
      showToast('请选择包含 dwrg.exe 的第五人格游戏根目录，不要选择 idv-login 安装目录或它的上级目录')
      return
    }
    setGameDirectories((current) => ({ ...current, [key]: picked }))
    setConfirmed(false)
  }

  const toggle = (candidate: ReviewGameCandidate): void => {
    const key = candidateKey(candidate)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    setConfirmed(false)
  }

  const useScreenshot = (candidate: ReviewGameCandidate): boolean =>
    screenshotChoices[candidateKey(candidate)] ?? (candidate.game !== 'extension' && !!manual && !!candidate.suggestedScreenshotDirectory)

  const chooseScreenshot = (candidate: ReviewGameCandidate, checked: boolean): void => {
    const key = candidateKey(candidate)
    setScreenshotChoices(current => ({...current, [key]: checked}))
    setConfirmed(false)
  }

  const selectable = (candidate: ReviewGameCandidate): boolean =>
    !candidate.alreadyAdded && !addedKeys.has(candidateKey(candidate))

  const selectedCandidates = candidates.filter(candidate => selectable(candidate) && selected.has(candidateKey(candidate)))

  const addSelected = async (): Promise<void> => {
    if (!confirmed || selectedCandidates.length === 0 || adding) return
    setAdding(true)
    setError('')
    let added = 0
    let skipped = 0
    const failures: string[] = []
    try {
      const apps = await window.api.listApps()
      const justAdded = new Set(addedKeys)
      for (const candidate of selectedCandidates) {
        const key = candidateKey(candidate)
        if (justAdded.has(key) || isGameDiscoveryCandidateAlreadyAdded(candidate, apps)) {
          skipped++
          justAdded.add(key)
          continue
        }
        try {
          // The Identity V game root is an optional process-monitoring hint.
          // Omitting it keeps the launcher/tool directory out of gameDirectory
          // and leaves monitoring disabled rather than watching the whole PC.
          const gameDirectory = candidate.requiresGameDirectory
            ? gameDirectoryFor(candidate) || null
            : undefined
          const app = candidate.game === 'extension'
            ? await window.api.importExtensionGame(candidate.ticket, useScreenshot(candidate))
            : await window.api.addApp(discoveredGameToNewApp(candidate, {
            gameDirectory,
            useScreenshotSuggestion: useScreenshot(candidate)
          }))
          if (!app) continue
          apps.push(app)
          justAdded.add(key)
          added++
        } catch (error) {
          failures.push(`「${candidate.name}」${errorText(error)}`)
        }
      }
      setAddedKeys(justAdded)
      setSelected(new Set())
      setConfirmed(false)
      if (added) {
        onAdded?.()
        showToast(`已添加 ${added} 款游戏${skipped ? `，跳过 ${skipped} 个已存在项` : ''}`)
      } else if (skipped && failures.length === 0) {
        showToast('所选游戏都已经存在，没有重复添加')
      }
      if (failures.length) {
        const detail = failures.join('；')
        setError(`${failures.length} 款游戏添加失败：${detail}`)
        showToast(`有 ${failures.length} 款游戏添加失败：${detail}`)
      }
    } catch (addError) {
      const message = errorText(addError)
      setError(`读取应用列表失败：${message}`)
      showToast(`添加游戏失败：${message}`)
    } finally {
      setAdding(false)
    }
  }

  const backgroundBusy = stored?.phase === 'pending' || stored?.phase === 'running'

  return (
    <section className="game-discovery" aria-label="查找本机游戏">
      <div className="game-discovery-head">
        <div className="game-discovery-copy">
          <div className="game-discovery-title">
            {firstUse && stored && !manual ? '首次使用：查找本机游戏' : stored && !manual ? '升级时查找的游戏' : '查找本机游戏'}
          </div>
          <div className="game-discovery-desc">
            {stored && !manual
              ? (stored.message || '正在准备查找') + (stored.result ? ` · 已发现 ${stored.result.candidates.length} 项` : '')
              : '快速查找会核对 Windows 安装记录和常见位置。深度查找会遍历本机磁盘，寻找未登记或已移动的副本。'}
          </div>
        </div>
        <div className="game-discovery-actions">
          {(result || scanning) && !firstUse && (
            <button className="btn sm ghost" onClick={cancel} disabled={adding}>
              {scanning ? (manual?.mode === 'deep' ? '取消深度查找' : '取消查找') : stored ? (autoOpen ? '收起结果' : '稍后核对') : '关闭结果'}
            </button>
          )}
          {stored && !scanning && <>
            {stored.result && !expanded && !manual && <button className="btn sm" onClick={() => setExpanded(true)}>查看结果</button>}
            {(stored.phase === 'failed' || stored.phase === 'deferred') && <button className="btn sm" onClick={() => void background('retry')}>重试快速查找</button>}
            {(stored.phase === 'done' || stored.phase === 'running' && !!stored.result) && result &&
              <button className="btn sm ghost" disabled={adding} onClick={() => void background('reviewed')}>完成核对</button>}
          </>}
          {firstUse && stored && <button className="btn sm ghost" disabled={adding} onClick={() => void background('skip')}>跳过，进入启动器</button>}
          {!scanning && !backgroundBusy && <>
            {(!stored || stored.phase === 'done') &&
              <button className="btn sm game-discovery-scan" disabled={adding} onClick={() => void scan('quick')}>
                {result || stored?.result ? '快速刷新' : '快速查找'}
              </button>}
            <button className="btn sm game-discovery-scan" disabled={adding} title="遍历本机磁盘，查找未登记或已移动的副本"
              onClick={() => void scan('deep')}>深度查找</button>
            {hasGameProfiles(library) && <button className="btn sm" disabled={adding}
              onClick={() => void chooseProfileRoot()}>选择扩展游戏目录</button>}
          </>}
        </div>
      </div>

      {error && (
        <div className="game-discovery-error" role="alert">
          {error}
        </div>
      )}
      {scanning && <div role="status" className="game-discovery-hint">{progress}</div>}
      {result?.mode === 'quick' && !scanning && <div className="game-discovery-hint">快速查找范围为 Windows 安装记录和常见位置。</div>}
      {result?.coverage && result.mode !== 'quick' && <details className={result.coverage.complete ? 'game-discovery-hint' : 'game-discovery-warning'}>
        <summary>已完整检查 {result.coverage.completedRoots?.length ?? (result.coverage.complete ? result.coverage.roots.length : 0)} 个卷或挂载目录
          {result.coverage.issueCount > 0 && `，${result.coverage.issueCount} 个位置未能检查`}</summary>
        {(result.coverage.completedRoots ?? (result.coverage.complete ? result.coverage.roots : [])).map(root => <div key={root}>{root}</div>)}
        {result.coverage.issues.slice(0,5).map((item,index) => <div key={index}>{item.path} · {item.reason}</div>)}
      </details>}

      {result && result.warnings.length > 0 && (
        <div className="game-discovery-warning">
          {result.warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </div>
      )}

      {!result && !scanning && stored?.phase !== 'running' && (
        <div className="game-discovery-hint">
          勾选游戏并核对路径后，即可确认添加。
          官方启动器位于游戏目录上层时，默认启动会使用官方启动器，而使用时长仍跟随实际游戏进程。
          第五人格的 idv-login 安装目录与游戏目录可能不同；可以顺便选择含 dwrg.exe 的真实游戏根目录用于计时，
          不选择也可以直接添加，启动和更新都不受影响。
        </div>
      )}

      {result && candidates.length === 0 && !scanning && (manual || !stored || stored.phase === 'done') && (
        <div className="game-discovery-empty">
          {result.mode === 'quick' ? '未找到已安装的游戏。可深度查找未登记或已移动的副本。' : '在已检查的位置未找到可添加的游戏。'}
          {firstUse && stored && (
            <div>
              <button className="btn sm primary" disabled={adding} onClick={() => void background('reviewed')}>
                继续使用启动器
              </button>
            </div>
          )}
        </div>
      )}

      {result && candidates.length > 0 && (
        <div
          className="game-discovery-list"
          // The review workspace gives this list the only scroll area. Making
          // the container focusable keeps wheel and keyboard scrolling usable
          // without adding another visual control.
          tabIndex={0}
          aria-label="发现的游戏列表，可使用鼠标滚轮或方向键浏览"
        >
          {candidates.map((candidate) => {
            const key = candidateKey(candidate)
            const added = candidate.alreadyAdded || addedKeys.has(key)
            const available = selectable(candidate)
            const gameDirectory = gameDirectoryFor(candidate)
            return (
              <div className={`game-discovery-item${added ? ' added' : ''}`} key={key}>
                <Checkbox
                  checked={!added && selected.has(key)}
                  disabled={!available || added || adding}
                  onChange={() => toggle(candidate)}
                  title={added ? '已在启动器中' : `选择${candidate.name}`}
                />
                <div className="game-discovery-item-main">
                  <div className="game-discovery-item-title">
                    {candidate.name}
                    {candidate.edition && <span className="game-discovery-badge">{candidate.edition}</span>}
                    <span className="game-discovery-badge">{sourceLabel(candidate.source)}</span>
                    {added && <span className="game-discovery-badge added">已添加</span>}
                  </div>
                  <div className="game-discovery-path" title={candidate.executablePath}>
                    {candidate.executablePath}
                  </div>
                  {candidate.game === 'extension' && <div className="game-discovery-meta">
                    扩展来源：{candidate.owner} · 计时程序：{candidate.monitorPath}。添加时请在文件选择框中选定上方启动程序。
                  </div>}
                  <div className="game-discovery-meta">
                    已核对启动文件与安装目录特征：{candidate.marker}
                  </div>
                  {candidate.version && (
                    <div className="game-discovery-meta">已安装版本：{candidate.version}</div>
                  )}
                  {candidate.missingLauncher && <div className="game-discovery-warning">{candidate.missingLauncher}</div>}
                  {candidate.game === 'identityv' && candidate.requiresGameDirectory && (
                    <div className="game-discovery-meta">
                      默认启动：点我启动工具.bat --open-ui（只打开 idv-login 界面，不读取账号，不自动登录）
                    </div>
                  )}
                  {candidate.launch?.targetPath && !samePath(candidate.launch.targetPath, candidate.executablePath) && (
                    <div className="game-discovery-meta" title={candidate.launch.targetPath}>
                      默认启动：{candidate.launchName ?? '官方启动器'}（{candidate.launch.targetPath}
                      {candidate.launch.arguments ? ` ${candidate.launch.arguments}` : ''}）
                    </div>
                  )}
                  {candidate.monitorProcessNames && candidate.monitorProcessNames.length > 0 && (
                    <div className="game-discovery-meta">
                      跟踪实际游戏进程：{candidate.monitorProcessNames.join('、')}
                      {candidate.requiresGameDirectory
                        ? gameDirectory ? '（仅在所选游戏根目录内匹配）' : '（选择游戏根目录后启用）'
                        : ''}
                    </div>
                  )}
                  {candidate.requiresGameDirectory && !added && (
                    <>
                      <div className="game-discovery-meta" title={gameDirectory || undefined}>
                        第五人格游戏根目录（可选，用于识别 dwrg.exe 和计时）：{gameDirectory || '未选择'}
                      </div>
                      <div className="game-discovery-meta">
                        <button
                          type="button"
                          className="btn sm ghost"
                          disabled={adding}
                          onClick={() => void pickGameDirectory(candidate)}
                        >
                          {gameDirectory ? '重新选择游戏根目录' : '选择游戏根目录（可选）'}
                        </button>
                      </div>
                      {!gameDirectory && (
                        <div className="game-discovery-meta">
                          不选择也可以添加；只影响 dwrg.exe 的使用时长跟踪，不影响启动和更新。
                        </div>
                      )}
                    </>
                  )}
                  {candidate.suggestedScreenshotDirectory && (
                    <div className="game-discovery-meta" title={candidate.suggestedScreenshotDirectory}>
                      已验证截图目录：{candidate.suggestedScreenshotDirectory}
                    </div>
                  )}
                  {candidate.suggestedScreenshotDirectory && !added && (
                    <div className="game-discovery-meta">
                      <Checkbox
                        checked={useScreenshot(candidate)}
                        disabled={adding}
                        onChange={checked => chooseScreenshot(candidate, checked)}
                        label="添加时一并使用这个截图目录"
                      />
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {result && candidates.length > 0 && (
        <div className="game-discovery-confirm">
          <Checkbox
            checked={confirmed}
            disabled={selectedCandidates.length === 0 || adding}
            onChange={setConfirmed}
            label="我已核对以上路径，确认添加所选游戏"
          />
          <button
            className="btn sm primary"
            disabled={!confirmed || selectedCandidates.length === 0 || adding}
            onClick={() => void addSelected()}
          >
            {adding ? '添加中…' : `添加所选${selectedCandidates.length ? `（${selectedCandidates.length}）` : ''}`}
          </button>
        </div>
      )}
    </section>
  )
}
