import type { ReactElement } from 'react'
import {
  releaseOperations,
  type ReleaseOperation,
  type ReleaseOperationPhase,
  type UpgradeMigrationState
} from '@shared/upgradeMigration'
import GameDiscovery from './GameDiscovery'
import TaskWorkspace from './TaskWorkspace'
import { useUpgradeTasks } from './useUpgradeTasks'
import '../assets/upgradeLoading.css'

const phaseLabel: Record<ReleaseOperationPhase, string> = {
  pending: '待处理',
  running: '进行中',
  done: '已完成',
  failed: '待重试',
  deferred: '已暂停'
}

/**
 * Wallpaper ids are opaque; never let a raw id read as the user-facing name.
 * Stored ids can carry a real extension (`<uuid>.jpg`), so test the stem while
 * still returning meaningful file names with their suffix intact.
 */
export function wallpaperLabel(name: string): string {
  const value = name.trim()
  if (!value) return '当前壁纸'
  const stem = value.replace(/\.[^.\\/]+$/, '')
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stem)) return '当前壁纸'
  if (/^[0-9a-f]{16,}$/i.test(stem)) return '当前壁纸'
  return value
}

interface UpgradeStep {
  id: string
  name: string
  label: string
  phase: ReleaseOperationPhase
  current: boolean
}

interface UpgradeView {
  title: string
  message: string
  target: string
  steps: UpgradeStep[]
  /** 0-100 for the active unit, never a made-up timer estimate. */
  percent: number
  /** `true` when the percentage counts wallpaper items; otherwise it counts steps. */
  taskProgress: boolean
  progressText: string
  progressValueText: string
  current: UpgradeMigrationState['current']
  wallpaperName: string
  stage: string
  currentIndex: number
  total: number
  processed: number
  failed: number
  pending: number
  errors: string[]
  discovery?: ReleaseOperation
  discoveryReady: boolean
}

/**
 * Data adapter: turns the queue snapshot into the small view model rendered by
 * the shared workspace. Release recipes can replace this function without
 * touching the shell or the discovery review.
 */
export function buildView(status: UpgradeMigrationState | null, stage: string, lastError: string): UpgradeView {
  const operations = status?.operations ?? []
  const currentId = status?.operation
  const finishedSteps = operations.filter((op) => op.phase === 'done').length
  const steps: UpgradeStep[] = operations.map((op) => ({
    id: op.id,
    name: releaseOperations[op.id].name,
    label: phaseLabel[op.phase],
    phase: op.phase,
    current: op.id === currentId
  }))

  const total = status?.total ?? 0
  const done = status?.done ?? 0
  const skipped = status?.skipped ?? 0
  const failed = status?.failed ?? 0
  const processed = done + skipped
  // Item progress is only meaningful once the wallpaper queue exists. Other
  // operations are discrete steps: show that unit instead of a fake percentage.
  const taskProgress = currentId === 'wallpapers' && total > 0
  const percent = taskProgress
    ? Math.max(0, Math.min(100, status?.percent ?? 0))
    : operations.length
      ? Math.round((100 * finishedSteps) / operations.length)
      : 0
  const progressText = taskProgress
    ? `壁纸 ${processed} / ${total} 张`
    : operations.length
      ? `步骤 ${finishedSteps} / ${operations.length} 项`
      : ''
  const progressValueText = !progressText
    ? '正在准备'
    : taskProgress
      ? `${progressText}，${percent}%`
      : progressText

  const discovery = operations.find((op) => op.id === 'discover-games')
  const discoveryReady = !!discovery && discovery.phase === 'running' && !!discovery.result && !discovery.reviewed
  const errors = [...(status?.errors ?? [])]
  if (lastError && !errors.includes(lastError)) errors.unshift(lastError)
  const current = status?.current ?? null
  const currentIndex = total ? Math.min(total, processed + (current ? 1 : 0)) : 0

  return {
    // The ledger target owns this batch; it is not the build currently running.
    title: '完成更新任务',
    message: status?.message || (status ? '正在准备升级…' : '正在检查升级状态…'),
    target: status?.target ?? '',
    steps,
    percent,
    taskProgress,
    progressText,
    progressValueText,
    current,
    wallpaperName: current ? wallpaperLabel(current.wallpaperName) : '',
    stage,
    currentIndex,
    total,
    processed,
    failed,
    pending: status?.pending ?? 0,
    errors,
    discovery,
    discoveryReady
  }
}

/**
 * One-time upgrade workspace. Queue ownership, retries and host repair live in
 * `useUpgradeTasks`; this component only decides presentation.
 */
export default function UpgradeLoading({
  initial,
  onDone
}: {
  initial: UpgradeMigrationState | null
  onDone: (status: UpgradeMigrationState) => void
}): ReactElement {
  const { status, stage, lastError, busy, retrying, needsHost, hostUpdate, retry, finish, skipDiscovery, repairHost } =
    useUpgradeTasks(initial, onDone)
  const view = buildView(status, stage, lastError)
  const discoveryPending = !!view.discovery && view.discovery.phase !== 'done'
  const canRetry = !!lastError || !!status?.canRetry
  const stepList = view.steps.length > 0 ? (
    <ol className="upgrade-loading-steps" aria-label="升级步骤">
      {view.steps.map((step) => (
        <li key={step.id} data-phase={step.phase} aria-current={step.current ? 'step' : undefined}>
          <span className="upgrade-loading-step-dot" aria-hidden />
          <span className="upgrade-loading-step-name">{step.name}</span>
          <span className="upgrade-loading-step-state">{step.label}</span>
        </li>
      ))}
    </ol>
  ) : null
  const hint = busy && view.pending > 0
    ? '升级只处理一次，已完成的项目不会重复计算；关闭后重新打开会继续。'
    : view.failed > 0
      ? `有 ${view.failed} 张壁纸未能处理。可以重试；完成后会保留这些壁纸的原始图片和当前显示方式。`
      : ''

  const footer = needsHost ? (
    <>
      <p className="upgrade-loading-note">
        当前安装缺少离线壁纸组件。补全安装后，启动器会从已保存的进度继续。
        {hostUpdate && (
          <span> {hostUpdate.error || hostUpdate.message}
            {hostUpdate.phase === 'downloading' ? ` ${Math.round(hostUpdate.percent)}%` : ''}
          </span>
        )}
      </p>
      <div className="upgrade-loading-actions">
        <button className="btn primary" disabled={busy} onClick={() => void repairHost()}>
          补全当前版本安装
        </button>
      </div>
    </>
  ) : canRetry || status?.canFinish || discoveryPending || hint ? (
    <>
      {hint && <p className="upgrade-loading-note">{hint}</p>}
      {(canRetry || status?.canFinish || discoveryPending) && (
        <div className="upgrade-loading-actions">
          {canRetry && (
            <button className="btn" disabled={busy || retrying} onClick={() => void retry()}>
              {retrying ? '正在重试…' : '重试失败项'}
            </button>
          )}
          {status?.canFinish && (
            <button className="btn primary" disabled={busy} onClick={() => void finish()}>
              {view.failed > 0 ? '保留原图并继续' : '继续使用启动器'}
            </button>
          )}
          {discoveryPending && (
            <button className="btn sm ghost" disabled={busy} onClick={() => void skipDiscovery()}>
              跳过本次导入
            </button>
          )}
        </div>
      )}
    </>
  ) : undefined

  return (
    <TaskWorkspace
      label="启动器升级"
      className="upgrade-loading"
      wide={view.discoveryReady}
      review={view.discoveryReady}
      head={
        <>
          <div className="upgrade-loading-heading">
            <div className="upgrade-loading-heading-copy">
              <h2>{view.title}</h2>
            </div>
            {view.target && <span className="upgrade-loading-version">{view.target} 版任务</span>}
          </div>
          <p className="upgrade-loading-message" aria-live="polite">{view.message}</p>
          <div className="upgrade-loading-progress-line">
            <div
              className="progress upgrade-loading-progress"
              role="progressbar"
              aria-label="升级进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={view.percent}
              aria-valuetext={view.progressValueText}
            >
              <div className="progress-fill" style={{ width: `${view.percent}%` }} />
            </div>
            {view.taskProgress && <span className="upgrade-loading-percent">{view.percent}%</span>}
          </div>
          {view.progressText && (
            <div className="upgrade-loading-meta">
              <span>{view.progressText}</span>
            </div>
          )}
        </>
      }
      footer={footer}
    >
      {view.discoveryReady ? (
        <div className="upgrade-loading-review">
          {stepList}
          <p className="upgrade-loading-review-hint">
            已快速核对系统安装记录和常见位置。只有勾选并确认的游戏才会添加。
          </p>
          <GameDiscovery upgrade={view.discovery} autoOpen />
        </div>
      ) : (
        <div className="upgrade-loading-content">
          {stepList}

          {view.current && (
            <div className="upgrade-loading-current">
              <div className="upgrade-loading-current-head">
                <strong>{view.current.appName}</strong>
                {view.total > 0 && (
                  <span className="upgrade-loading-index">第 {view.currentIndex} / {view.total} 张</span>
                )}
              </div>
              {view.wallpaperName && <span>{view.wallpaperName}</span>}
              <small>{view.stage || view.current.stage || '等待处理'}</small>
            </div>
          )}

          {!view.current && view.pending > 0 && stage && (
            <p className="upgrade-loading-stage">{stage}</p>
          )}

          {view.errors.length > 0 && (
            <ul className="upgrade-loading-errors" aria-label="升级错误">
              {view.errors.slice(0, 5).map((error, index) => (
                <li key={index}>{error}</li>
              ))}
            </ul>
          )}

          {!view.steps.length && !view.errors.length && (
            <p className="upgrade-loading-stage">正在核对本次升级需要处理的项目…</p>
          )}
        </div>
      )}
    </TaskWorkspace>
  )
}
