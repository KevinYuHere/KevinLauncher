import { useEffect, useState } from 'react'
import type { AddonDescriptor, AppEntry } from '@shared/types'
import { backgroundUrl, iconUrl, VIDEO_RE } from '../media'
import { failureText, formatPlayTime } from '../format'
import { showToast } from './toast'
import { confirm } from './confirm'
import GalleryView from './GalleryView'
import PlayTimeView from './PlayTimeView'
import GachaView from './GachaView'
import Icon from './Icon'
import './launcherHub.css'

export default function ArchiveView({ addons, active, back, restore }: {
  addons: AddonDescriptor[]; active: boolean; back: () => void; restore: (id: string) => void
}) {
  const [games, update] = useState<AppEntry[]>()
  const [totals, store] = useState<Record<string,number>>({})
  const [error, fail] = useState('')
  const [current, open] = useState<{ entry: AppEntry; page: 'gallery' | 'play' | 'draws' }>()
  useEffect(() => {
    let valid = true
    void window.api.archivedApps().then(rows => { if (valid) update(rows) }).catch(e => {
      if (valid) fail(failureText(e, '档案暂时不可用'))
    })
    void window.api.playTimeTotals().then(t => { if (valid) store(t) }).catch(() => {})
    return () => { valid = false }
  }, [])
  const restoreGame = async (entry: AppEntry) => {
    if (!await confirm('将「' + entry.name + '」恢复到应用栏？如果安装位置有变，请先在设置中修改启动路径。')) return
    try {
      await window.api.restoreArchivedApp(entry.id)
      restore(entry.id)
    } catch (e) { showToast(failureText(e, '恢复应用失败')) }
  }
  if (current) {
    const { entry, page } = current
    const close = () => open(undefined)
    if (page === 'play') return <PlayTimeView entry={entry} onBack={close} />
    if (page === 'gallery') return <GalleryView entry={entry} active={active} onBack={close} onEdit={close} onClearRange={close} />
    return <GachaView entry={entry} addon={addons.find(x => x.id === entry.addonId)} updating={false} onBack={close} onToast={showToast} />
  }
  return <div className="page hub-page">
    <div className="page-header">
      <div><h1 className="page-title">游戏档案馆</h1>
        <p className="page-subtitle">恢复应用后，可继续使用原有记录。</p>
      </div>
      <button className="btn ghost page-back" onClick={back}>
            <Icon name="chevronLeft" size={16} />返回主页</button>
    </div>
    <div className="page-body">
      {error ? <section className="panel empty" role="alert">{error}</section> :
        !games?.length ? <div className="panel empty"><div className="empty-icon"><Icon name="folder" size={26} /></div>
          <div className="empty-title">{games ? '收藏下一段旅程' : '正在读取档案…'}</div>
          {games && <p>在应用设置中移除游戏时，可同时备份图库照片。早已移除、缺少身份信息的旧条目无法自动补建。</p>}
        </div> : <div className="hub-grid archive-grid">{games.map(entry => {
          const cover = backgroundUrl(entry.wallpapers[entry.wallpaperIndex]?.file)
          const icon = iconUrl(entry.iconFile)
          return <section className="panel hub-card" key={entry.id}>
            <div className="hub-cover" aria-hidden="true">
              <Icon name="folder" size={36} />
              {cover && !VIDEO_RE.test(cover) && <img loading="lazy" src={cover} alt="" onError={e => { e.currentTarget.hidden = true }} />}
            </div>
            <div className="panel-head">
              {icon && <img className="hub-icon" src={icon} alt="" />}
              <div className="hub-identity"><b title={entry.name}>{entry.name}</b>
                <span className="hint">{new Date(entry.archivedAt!).toLocaleDateString()} 归档</span>
              </div>
              <button className="btn sm" onClick={() => void restoreGame(entry)}>恢复应用</button>
            </div>
            <div className="panel-body draw-form">
              <div className="archive-facts">
                <span><Icon name="clock" size={16} />{totals[entry.id] ? formatPlayTime(totals[entry.id]) : '暂无时长'}</span>
                <span><Icon name="gallery" size={16} />{entry.savedPhotos?.length ? '已存 ' + entry.savedPhotos.length + ' 张照片' :
                  entry.screenshotDirectory ? '保留原图库路径' : '未绑定图库'}</span>
              </div>
              <div className="page-actions">
                <button className="btn sm" onClick={() => open({entry,page:'play'})}>使用时长</button>
                {(entry.savedPhotos?.length || entry.screenshotDirectory) && <button className="btn sm" onClick={() => open({entry,page:'gallery'})}>图库</button>}
                {addons.some(a => a.id === entry.addonId && a.capabilities.gacha) &&
                  <button className="btn sm" onClick={() => open({entry,page:'draws'})}>抽卡记录</button>}
              </div>
            </div>
          </section>
        })}</div>}
    </div>
  </div>
}
