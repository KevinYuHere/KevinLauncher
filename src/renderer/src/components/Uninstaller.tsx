import { useEffect, useState, type ReactElement } from 'react'
import type { UninstallerInfo } from '@shared/types'
import { failureText, formatBytes } from '../format'
import Checkbox from './Checkbox'
import { Aurora } from './Installer'
import Icon from './Icon'

/**
 * Self-drawn uninstaller, opened by `KevinLauncher.exe --uninstall` — which is
 * exactly what the Windows Settings → Apps entry runs. Full-window page in the
 * same style as the installer; the user chooses whether the user data folder is
 * kept.
 */
export default function Uninstaller(): ReactElement {
  const [info, setInfo] = useState<UninstallerInfo | null>(null)
  const [keepUserData, setKeepUserData] = useState(true)
  const [step, setStep] = useState<'confirm' | 'progress'>('confirm')
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.api.uninstallerInfo().then(setInfo).catch((failure: unknown) => {
      setError(failureText(
        failure,
        '无法读取卸载信息。请关闭卸载程序后重新打开。若仍失败，请从开始菜单再次运行卸载。'
      ))
    })
    return window.api.onUninstallerProgress((progress) => setStatus(progress.step))
  }, [])

  const run = async (): Promise<void> => {
    setError(null)
    setStep('progress')
    setStatus('正在准备…')
    try {
      await window.api.uninstallerRun(keepUserData)
    } catch (e) {
      setError(failureText(
        e,
        '卸载没有完成。请先退出启动器和文件管理器，再重试。不要手动删除安装目录。'
      ))
      setStep('confirm')
    }
  }

  return (
    <div className="setup">
      <Aurora />
      <div className="setup-drag" />

      <header className="setup-top">
        <img className="setup-logo" src="kevin-media://default/icon.png" alt="" />
        <div className="setup-brand">
          <div className="setup-brand-name">KevinLauncher</div>
          <div className="setup-brand-sub">
            {info
              ? `卸载程序 · ${info.version}`
              : error
                ? '无法读取卸载信息'
                : '正在读取卸载信息…'}
          </div>
        </div>
        <button
          className="setup-close"
          title={step === 'progress' ? '卸载进行中，无法关闭' : '关闭卸载程序'}
          aria-label={step === 'progress' ? '卸载进行中，无法关闭' : '关闭卸载程序'}
          disabled={step === 'progress'}
          onClick={() => window.api.windowClose()}
        >
          <Icon name="close" size={16} />
        </button>
      </header>

      <main className="setup-main" key={step}>
        {error && <div className="setup-warn setup-warn-block" role="alert">{error}</div>}
        {step === 'confirm' ? (
          <section className="setup-panel">
            <h1 className="setup-title-lg">卸载 KevinLauncher</h1>
            <p className="setup-sub">
              将移除程序、快捷方式、Windows 卸载入口和开机自启设置。你在安装目录中自行添加的文件会保留。
            </p>

            <ul className="setup-list">
              <li className="setup-list-path">
                <span>安装位置</span>
                <em>{info?.installDir ?? '…'}</em>
              </li>
              <li className="setup-list-path">
                <span>安装目录占用</span>
                <em>{info ? formatBytes(info.installSize) : '正在计算…'}</em>
              </li>
            </ul>

            <div className="setup-check">
              <Checkbox
                checked={keepUserData}
                onChange={setKeepUserData}
                label={<>
                  <b>保留用户数据</b>
                  <small>{info ? formatBytes(info.dataSize) : '正在计算大小…'}</small>
                  {info && <em className="setup-check-path">{info.dataDir}</em>}
                </>}
              />
            </div>
            <p className="setup-note">用户数据包括应用列表、使用时长、抽卡记录、图标和壁纸。保留后，重新安装时可以继续使用。</p>
          </section>
        ) : (
          <section className="setup-panel">
            <h1 className="setup-title-lg">正在卸载</h1>
            <p className="setup-sub">请保持此窗口打开。交给后台卸载程序后，窗口会自动关闭。</p>
            <div className="setup-bar" role="progressbar" aria-label="卸载进度">
              <span className="setup-bar-indeterminate" />
            </div>
            <div className="setup-meta">
              <span>{status}</span>
            </div>
          </section>
        )}
      </main>

      <footer className="setup-actions">
        {step === 'confirm' ? (
          <>
            {!keepUserData && (
              <div className="setup-warn" role="alert">
                卸载时会<b>永久删除</b>上面的用户数据目录，无法恢复。
              </div>
            )}
            <button className="btn" onClick={() => window.api.windowClose()}>
              取消
            </button>
            <button className="btn danger" disabled={!info} onClick={() => void run()}>
              确认卸载
            </button>
          </>
        ) : (
          <button className="btn" disabled>
            卸载中…
          </button>
        )}
      </footer>
    </div>
  )
}
