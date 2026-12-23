import type { AppEntry, UpdateInfo, UpdateStatus } from '@shared/types'

/** Identity V's independent idv-login update control (never the game module). */
export function isIdentityVApp(entry: Pick<AppEntry, 'addonId'> | null | undefined): boolean {
  return entry?.addonId === 'identityv'
}

/**
 * A cached installer is only *downloaded*; the UI must not claim it is
 * installed. Without a verified cached package this is an update action.
 */
export function identityVUpdateLabel(info: UpdateInfo | undefined): string {
  return info?.installerReady ? '打开安装包' : '更新第三方启动器'
}

interface ControlInputs {
  identityV: boolean
  starting?: boolean
  running: boolean
  info?: UpdateInfo
  status: UpdateStatus | null
}

interface PrimaryControl {
  action: 'launch' | 'stop' | 'update' | 'starting'
  label: string
  ring?: 'update' | 'pre'
  progress: number | null
  idle: boolean
}

/** Only an actual update may replace launch. The cap can pause or resume
 * a pre-download even when the body continues to launch the game. */
export function gameControls({ identityV, starting, running, info, status }: ControlInputs) {
  const phase = status?.phase
  const paused = phase === 'paused'
  const checking = phase === 'checking'
  const extracting = phase === 'extracting'
  const busy = checking || extracting || paused || phase === 'downloading'
  const updating = busy && status?.mode === 'update'
  const preloading = busy && status?.mode === 'preDownload'
  const preDone = phase === 'done' && status?.mode === 'preDownload'
  const preAvailable = !identityV && !busy && !preDone && !info?.preDownloadFinished && !!info?.preDownloadVersion
  const progress = status?.progress ?? 0
  const percent = Math.floor(progress * 100)

  let primary: PrimaryControl
  if (starting) {
    primary = { action: 'starting', label: '正在启动…', progress: null, idle: false }
  } else if (running) {
    primary = { action: 'stop', label: '停止', progress: null, idle: false }
  } else if (!identityV && updating) {
    const label = paused ? '已暂停'
      : checking ? (status.mainProgress === 1 && progress ? `校验 ${percent}%` : '检查中…')
        : extracting && !progress ? '安装中…' : `${percent}%`
    primary = { action: 'update', label, progress, ring: 'update', idle: false }
  } else if (!identityV && info?.hasUpdate) {
    primary = { action: 'update', label: '开始更新', progress: null, idle: false }
  } else if (!identityV && preloading) {
    primary = { action: 'launch', label: '启动', progress, ring: 'pre', idle: false }
  } else {
    primary = { action: 'launch', label: '启动', progress: null, ring: preAvailable ? 'pre' : undefined, idle: true }
  }

  // Identity V controls the login tool separately, including cached installers.
  const independent = identityV && (updating || (phase === 'error' && status?.mode === 'update') ||
    info?.installerReady === true || !!info?.hasUpdate)
    ? {
        disabled: extracting,
        updating,
        installer: info?.installerReady === true && !updating ? info.installerRef : undefined,
        label: extracting ? '正在安装…'
          : updating ? `${paused ? '已暂停' : checking ? '检查中' : '更新中'} · ${percent}%`
            : identityVUpdateLabel(info)
      }
    : null
  return { primary, independent, preAvailable, progress, percent, paused, checking, extracting }
}
