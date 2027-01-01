import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import Icon from './Icon'
import ScrollText from './ScrollText'
import type { AppEntry, UpdateInfo, UpdateStatus } from '@shared/types'
import { defaultLaunchMethod } from '@shared/appEntry'
import Ring from './Ring'
import { failureText, formatBytes, formatEta, formatSpeed } from '../format'
import { useDownloadSpeed } from '../useDownloadSpeed'
import { identityVUpdateLabel, isIdentityVApp } from '../gameControls'

interface UpdateViewProps {
  entry: AppEntry
  info: UpdateInfo | undefined
  status?: UpdateStatus
  onCheck: (appId: string, detail?: boolean, fresh?: boolean) => Promise<UpdateInfo | null>
  onBack: () => void
  onCenter?: () => void
  onToast: (message: string) => void
}

const IDLE = (appId: string): UpdateStatus => ({
  appId,
  phase: 'idle',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0
})

/**
 * Identity V starts and updates through the selected idv-login default BAT,
 * never through a legacy `idv-login.exe` shortcut. Keep the user guidance on
 * the real entry so a failed action points at the file that must exist.
 */
export const IDENTITY_V_START_ERROR =
  '无法开始更新 idv-login。请确认启动方式中的「点我启动工具.bat」仍然存在，并检查网络和下载目录权限后重试。游戏本体不受影响。'
export const IDENTITY_V_CHECK_ERROR =
  '暂时无法检查或更新 idv-login。请确认启动方式中的「点我启动工具.bat」仍然存在，并检查网络后重试。'

export default function UpdateView({
  entry,
  info,
  status: latestStatus,
  onCheck,
  onBack,
  onCenter,
  onToast
}: UpdateViewProps): ReactElement {
  const status = latestStatus ?? IDLE(entry.id)
  const [busy, setBusy] = useState(false)
  const autoChecked = useRef(false)
  const active = useRef(false)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const check = useCallback(async (detail = true, fresh = false): Promise<void> => {
    setBusy(true)
    try {
      const res = await onCheck(entry.id, detail, fresh)
      if (active.current && res?.message) onToast(res.message)
    } catch (error) {
      if (active.current) {
        onToast(failureText(error, '检查更新失败。请检查网络后重试。若仍失败，请确认游戏安装目录正确。'))
      }
    } finally {
      if (active.current) setBusy(false)
    }
  }, [entry.id, onCheck, onToast])

  // Entering the update page always asks for the detailed local-reuse estimate,
  // even when a cheap startup version check already supplied the versions.
  // The reference guard keeps React re-renders from starting another scan.
  useEffect(() => {
    if (!entry.addonId || autoChecked.current) return
    autoChecked.current = true
    void check(true)
  }, [entry.addonId, check])

  const start = useCallback(
    async (mode: 'update' | 'preDownload'): Promise<void> => {
      // The "open downloaded installer" action reopens the exact package the
      // visible check verified. It is not used while a task is running (the
      // same button resumes/cancels it) and it carries no path or URL.
      const installerRef = mode === 'update' &&
        status.phase !== 'checking' && status.phase !== 'downloading' &&
        status.phase !== 'extracting' && status.phase !== 'paused' &&
        isIdentityVApp(entry) && info?.installerReady === true
        ? info.installerRef
        : undefined
      try {
        await window.api.updateStart(entry.id, mode, installerRef)
      } catch (error) {
        onToast(failureText(
          error,
          installerRef
            ? '无法打开已校验的安装包。安装包可能已损坏或被改动，请点「检查更新」重新检查后再下载。游戏本体不受影响。'
            : isIdentityVApp(entry)
              ? IDENTITY_V_START_ERROR
              : mode === 'update'
                ? '无法开始更新。请确认游戏安装目录存在且磁盘空间充足，然后重试。'
                : '无法开始预下载。请确认游戏安装目录存在且磁盘空间充足，然后重试。'
        ))
      }
    },
    [entry, info, onToast, status.phase]
  )

  const checking = status.phase === 'checking'
  const running = checking || status.phase === 'downloading' || status.phase === 'extracting'
  const extracting = status.phase === 'extracting'
  const paused = status.phase === 'paused'
  const failed = status.phase === 'error'
  const done = status.phase === 'done'
  const busyDownload = running || paused
  const speed = useDownloadSpeed(status)
  const preActive = busyDownload && status.mode === 'preDownload'
  const mainActive = busyDownload && status.mode === 'update'
  const failedMode = failed ? status.mode : undefined
  const identityV = isIdentityVApp(entry)
  const installerReady = identityV && info?.installerReady === true
  const preAvailable = !identityV && !!info?.preDownloadVersion && !info?.preDownloadFinished
  const updateAvailable = !!info?.hasUpdate
  // Identity V actions open an already downloaded installer even though the
  // versions no longer report an update; a failed task must still be retryable.
  const idvFailed = identityV && failed && status.mode === 'update'
  const updateActionAvailable = identityV
    ? installerReady || updateAvailable || idvFailed
    : updateAvailable
  const hasDownloadCard =
    preAvailable || updateActionAvailable || preActive || mainActive || failed || done
  const idvSource = defaultLaunchMethod(entry)?.targetPath.trim() || ''
  const idvActionLabel = identityVUpdateLabel(info)
  const percent = Math.floor(status.progress * 100)
  const secondary = running && status.mainProgress !== undefined
  const mainPercent = secondary ? (status.mainProgress ?? 0) * 100 : percent
  const pending = running && status.progress === 0 && !status.totalBytes && (secondary || extracting || status.phase === 'downloading')
  const remaining =
    speed > 0 && status.totalBytes > 0 ? (status.totalBytes - status.downloadedBytes) / speed : null
  const rawInfoNotice = info?.message?.trim()
  const infoNoticeIsTechnical = !!rawInfoNotice && (
    /Error invoking remote method/i.test(rawInfoNotice) ||
    /fetch failed/i.test(rawInfoNotice) ||
    /\b(EACCES|EPERM|ENOSPC|ENOENT|EBUSY|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET)\b/.test(rawInfoNotice)
  )
  const infoNotice = !identityV && info?.preDownloadFinished && !infoNoticeIsTechnical
    ? info.hasUpdate
      ? '预下载已完成，可以直接点「更新」完成安装。'
      : '预下载已完成。版本开放后再点「更新」完成安装。'
    : rawInfoNotice
  const mainRemaining = info?.mainRemainingBytes
  const preRemaining = info?.preDownloadRemainingBytes

  return (
    <div className="page update-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <span className="page-heading">{identityV ? '第三方启动器更新' : '更新'}</span><ScrollText className="page-context" text={entry.name} revealOnFocus />
          </h1>
          <p className="page-subtitle">
            {identityV
              ? info
                ? `idv-login ${info.currentVersion ?? '未知'} → ${info.latestVersion ?? '未知'}（只更新第三方启动器）`
                : busy
                  ? '正在获取 idv-login 版本信息…'
                  : autoChecked.current
                    ? '未获取到 idv-login 版本信息，请点「检查更新」重试'
                    : '正在获取 idv-login 版本信息…'
              : info
                ? `当前版本 ${info.currentVersion ?? '未知'} → 最新版本 ${info.latestVersion ?? '未知'}`
                : busy
                  ? '正在获取版本信息…'
                  : autoChecked.current
                    ? '未获取到版本信息，请点「检查更新」重试'
                    : '正在获取版本信息…'}
          </p>
        </div>
        <div className="page-actions">
          {onCenter && <button className="btn" onClick={onCenter}>更新中心</button>}
          <button className="btn ghost page-back" onClick={onBack}>
            <Icon name="chevronLeft" size={16} />
            返回主页
          </button>
        </div>
      </div>

      <div className="page-body">
        {hasDownloadCard && (
          <div className="panel update-task">
            <div className="panel-head">
              <div className="panel-title">{identityV ? '第三方启动器下载' : '更新任务'}</div>
              <div className="page-actions">
                {!identityV && (preActive ? (
                  running ? (
                    <button className="btn primary" onClick={() => void window.api.updateCancel(entry.id)}>
                      暂停预下载
                    </button>
                  ) : (
                    <button className="btn primary" onClick={() => void start('preDownload')}>
                      继续预下载
                    </button>
                  )
                ) : preAvailable && !mainActive && !done ? (
                  <button className={updateActionAvailable ? 'btn' : 'btn primary'} onClick={() => void start('preDownload')}>
                    {failedMode === 'preDownload' ? '重试预下载' : '预下载'}
                  </button>
                ) : null)}
                {mainActive ? (
                  running ? (
                    <button
                      className="btn primary"
                      disabled={identityV && extracting}
                      onClick={() => void window.api.updateCancel(entry.id)}
                    >
                      {identityV
                        ? checking
                          ? '暂停检查'
                          : extracting ? '正在准备安装包…' : '暂停下载安装包'
                        : checking ? '暂停检查' : '暂停更新'}
                    </button>
                  ) : (
                    <button className="btn primary" onClick={() => void start('update')}>
                      {identityV ? '继续下载安装包' : '继续更新'}
                    </button>
                  )
                ) : updateActionAvailable && !preActive && (identityV || !done) ? (
                  <button className="btn primary" onClick={() => void start('update')}>
                    {identityV ? idvActionLabel : failedMode === 'update' ? '重试更新' : '下载并更新'}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="panel-body">
              {busyDownload ? (
                <div className="update-progress">
                  <div className="dl-row">
                    <Ring value={status.progress} />
                    <div className="dl-row-info">
                      <div className="dl-row-percent">{running ? pending ? '处理中…' : `${percent}%` : '已暂停'}</div>
                      <div className="dl-row-sub">
                        {secondary && (checking || extracting)
                          ? status.mainProgress ? '游戏主体已处理完成' : '正在准备游戏资源…'
                          : running
                          ? checking
                            ? (status.message ?? '正在检查本地游戏文件…')
                            : extracting
                              ? (status.message ?? (identityV ? '正在准备安装包…' : '正在应用更新…'))
                              : status.totalBytes > 0 ? formatSpeed(speed) : (status.message ?? '正在处理游戏资源…')
                          : '已暂停，可点上方按钮继续'}
                        {!checking && status.totalBytes > 0 && (
                          <>
                            {' '}· {formatBytes(status.downloadedBytes)} / {formatBytes(status.totalBytes)}
                          </>
                        )}
                      </div>
                    </div>
                    <div className="dl-row-eta">
                      {running
                        ? checking
                          ? ''
                          : extracting
                            ? (identityV ? '正在准备安装' : '正在安装')
                            : formatEta(remaining)
                        : ''}
                    </div>
                  </div>
                  {secondary && (
                    <div className="update-progress-meta">
                      <span>{status.mode === 'preDownload' ? '预下载主体' : '游戏主体'}</span>
                      <span>{mainPercent}%</span>
                    </div>
                  )}
                  <div className="progress" role="progressbar" aria-label="更新任务进度"
                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={pending && !secondary ? undefined : mainPercent}>
                    <div className={pending && !secondary ? 'progress-fill setup-bar-indeterminate' : 'progress-fill'}
                      style={pending && !secondary ? undefined : { width: `${mainPercent}%` }} />
                  </div>
                  {secondary && <>
                    <div className="update-progress-meta">
                      <span>{status.message}</span>
                      {!pending && <span>{percent}%</span>}
                    </div>
                    <div className="progress" role="progressbar" aria-label={status.message}
                      aria-valuemin={0} aria-valuemax={100} aria-valuenow={pending ? undefined : percent}>
                      <div className={pending ? 'progress-fill setup-bar-indeterminate' : 'progress-fill'}
                        style={pending ? undefined : { width: `${percent}%` }} />
                    </div>
                  </>}
                  <div className="update-progress-meta">
                    <span>
                      {checking
                        ? '本地检查不统计下载速度与预计时间。'
                        : extracting
                          ? (identityV
                            ? '正在准备并打开安装程序，请勿关闭启动器。'
                            : '正在写入游戏文件，请勿关闭启动器。')
                          : secondary ? undefined : status.message}
                    </span>
                  </div>
                </div>
              ) : failed ? (
                <div className="hint" role="alert">
                  <div>
                    {failureText(
                      status.message || (identityV ? '第三方启动器更新失败' : '更新失败'),
                      identityV
                        ? '第三方启动器更新没有完成。请检查网络、下载目录写入权限和 idv-login 配置后重试。游戏本体不受影响。'
                        : failedMode === 'preDownload'
                          ? '预下载没有完成。请检查网络、磁盘空间和游戏安装目录后重试。'
                          : '更新没有完成。请检查网络、磁盘空间和游戏安装目录后重试。'
                    )}
                  </div>
                  {status.totalBytes > 0 && (
                    <div style={{ marginTop: 8 }}>
                      上次进度 {percent}% · {formatBytes(status.downloadedBytes)} / {formatBytes(status.totalBytes)}
                    </div>
                  )}
                </div>
              ) : done ? (
                <p className="hint">
                  {identityV
                    ? '安装包已下载并已打开安装程序。是否安装完成以安装程序为准；可再次点击「打开安装包」。'
                    : status.mode === 'preDownload'
                      ? '预下载完成。版本开放后再点「更新」完成安装。'
                      : '更新完成，请启动游戏。'}
                </p>
              ) : (
                <>
                  {info?.supported ? (
                    <>
                      <p className="hint">
                        {identityV
                          ? installerReady
                            ? '已下载安装包。点击「打开安装包」可再次打开；打开前只在本机重新校验，不会联网改用新版本。更新只针对 idv-login，不会改动第五人格游戏本体。'
                            : '将下载 idv-login 第三方启动器安装包并在完成后自动打开。更新只针对 idv-login，不会改动第五人格游戏本体；已下载不代表已安装。'
                          : '更新会写入游戏安装目录，只替换有变化的文件。可暂停后继续。开始前请关闭游戏、确认磁盘空间充足，重要文件请先备份。'}
                      </p>
                      {!identityV && preAvailable && (
                        <p className="hint">
                          预下载会提前下载新版本文件，版本开放后再点「更新」完成安装。
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="hint">
                      {identityV
                        ? IDENTITY_V_CHECK_ERROR
                        : '该游戏暂不支持由本启动器下载更新，请使用游戏官方启动器更新。'}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        <div className="panel update-details">
          <div className="panel-head">
            <div className="panel-title">版本信息</div>
            <button className={hasDownloadCard ? 'btn sm' : 'btn sm primary'} disabled={busy || running} onClick={() => void check(true, true)}>
              {busy ? '检查中…' : '检查更新'}
            </button>
          </div>
          <div className="panel-body">
            <dl className="desc version-summary">
              <dt>{identityV ? '当前启动器版本' : '当前版本'}</dt>
              <dd>{info?.currentVersion ?? '—'}</dd>
              <dt>{identityV ? '最新启动器版本' : '最新版本'}</dt>
              <dd>{info?.latestVersion ?? '—'}</dd>
              {!identityV && (
                <>
                  <dt>预下载版本</dt>
                  <dd>
                    {info?.preDownloadVersion
                      ? `${info.preDownloadVersion}${info.preDownloadFinished ? '（已完成）' : ''}`
                      : '—'}
                  </dd>
                </>
              )}
            </dl>
            <dl className="desc version-facts">
              <dt>{identityV ? 'idv-login 位置' : '更新位置'}</dt>
              <dd>
                {identityV
                  ? (idvSource || entry.gameDirectory || '未配置 idv-login，请先选择启动文件')
                  : (entry.gameDirectory || '未单独设置，使用默认启动方式所在目录')}
              </dd>
              {identityV && info?.installerReady && (
                <>
                  <dt>安装包状态</dt>
                  <dd>已下载（尚未确认安装；检查不会自动打开安装包）</dd>
                </>
              )}
              {info && info.hasUpdate && info.mainSizeBytes > 0 && (
                <>
                  <dt>{identityV ? '安装包大小' : '更新包大小（原始）'}</dt>
                  <dd>{formatBytes(info.mainSizeBytes)}</dd>
                </>
              )}
              {info && info.hasUpdate && mainRemaining !== undefined && !info.mainRemainingUnknown && (
                <>
                  <dt>预计还需下载</dt>
                  <dd>
                    {mainRemaining > 0
                      ? formatBytes(mainRemaining)
                      : '0 B（本地内容可直接复用）'}
                  </dd>
                </>
              )}
              {info && info.hasUpdate && info.mainRemainingUnknown && (
                <>
                  <dt>预计还需下载</dt>
                  <dd>无法精确预估（开始更新后会按校验清单确认）</dd>
                </>
              )}
              {!identityV && info && info.preDownloadVersion && info.preDownloadSizeBytes > 0 && (
                <>
                  <dt>预下载大小（原始）</dt>
                  <dd>{formatBytes(info.preDownloadSizeBytes)}</dd>
                </>
              )}
              {!identityV && info && info.preDownloadVersion && preRemaining !== undefined && (
                <>
                  <dt>{info.preDownloadFinished ? '本地缓存' : '预计还需下载'}</dt>
                  <dd>
                    {info.preDownloadFinished
                      ? '0 B（已完成）'
                      : preRemaining > 0
                        ? formatBytes(preRemaining)
                        : '0 B（无需下载）'}
                  </dd>
                </>
              )}
            </dl>
            {infoNotice && (
              <p className="hint">
                {infoNoticeIsTechnical
                  ? failureText(
                    infoNotice,
                    identityV
                      ? '读取 idv-login 版本信息失败。请检查网络、GitHub 访问和 idv-login 配置后重试。'
                      : '读取游戏版本信息失败。请检查网络、磁盘空间和游戏安装目录后重试。'
                  )
                  : infoNotice}
              </p>
            )}
            {!identityV && info?.localReuseChecked && !infoNoticeIsTechnical && (info.hasUpdate || info.preDownloadVersion) && (
              <p className="hint">
                剩余下载量按本地游戏文件与已验证缓存估算，不是实际传输量。开始任务时会重新确认所需内容，进度中显示已传输的大小。
              </p>
            )}
            {identityV && (
              <p className="hint">
                这里只更新 idv-login 第三方启动器，不会更新或改动第五人格游戏本体。检查更新只读取版本与本地安装包状态，不会自动打开安装器；已缓存安装包时按钮显示为「打开安装包」。点击它会先在本机重新校验该安装包的大小和 SHA-256 再打开，不会联网改用新版本；安装包损坏时请点「检查更新」重新检查后再下载。已下载不等于已安装。
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
