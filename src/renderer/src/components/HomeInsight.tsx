import { useEffect, useState } from 'react'
import type { AppEntry, PlayTimeTotals, UpdateInfo } from '@shared/types'
import { dailyRows } from '@shared/dailyBoard'
import { formatPlayTime } from '../format'
import Icon from './Icon'

export default function HomeInsight({ entry, info, visible, daily, onShowStats }: {
  entry: AppEntry; info?: UpdateInfo | null; visible: boolean; daily: boolean; onShowStats?: () => void
}) {
  const [history, update] = useState<PlayTimeTotals>()
  const [now, tick] = useState(Date.now)
  const today = new Date(now).toDateString()
  useEffect(() => {
    if (!visible) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [visible])
  useEffect(() => {
    if (!visible) return
    let sequence = 0
    const refresh = () => {
      const request = ++sequence
      void window.api.playTimeSummary(entry.id, 7).then(t => { if (request === sequence) update(t) }).catch(() => {})
    }
    const off = window.api.onPlayTimeChanged(refresh)
    refresh()
    return () => { sequence++; off() }
  }, [visible, entry.id, today])
  const hour = new Date(now).getHours()
  const week = history?.daily.slice(-7) ?? []
  const max = Math.max(1, ...week.map(day => day.sec))
  const recent = week.filter(day => day.sec > 0).length
  const period = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
  const remaining = daily && entry.dailyCards?.length ? dailyRows([entry], [], [], now)
    .filter(r => r.visible && !r.done && entry.dailyCards?.some(c => c.key === r.card.key)).length : 0
  const message = info?.hasUpdate ? '可更新至 ' + (info.latestVersion ?? '新版本') :
    info?.preDownloadVersion ? info.preDownloadVersion + (info.preDownloadFinished ? ' 已预下载' : ' 可预下载') :
    remaining ? '还有 ' + remaining + ' 个日常目标' : history?.todaySec ? '今天已玩 ' + Math.ceil(history.todaySec / 60) + ' 分钟' :
    recent ? '近 7 天玩了 ' + recent + ' 天' : history?.totalSec ? '好久不见' : '从今天开始记录'
  const trend = week.length > 0 && (
    <>
      <span>近 7 天 <strong>{formatPlayTime(history?.weekSec ?? 0)}</strong></span>
      <span className="home-week" role="img" aria-label={week.map(day =>
        day.date + '，' + formatPlayTime(day.sec)).join('。')}>
        {week.map(day => (
          <i key={day.date} data-empty={!day.sec || undefined} style={{ height: 100 * day.sec / max + '%' }} />
        ))}
      </span>
    </>
  )
  return (
    <div className="home-insight">
      <div className="home-message"><span>{period}</span>{message}</div>
      {onShowStats ? (
        <button className="home-history hi-stats" onClick={onShowStats} title="查看使用时长">
          {trend || <span>查看使用时长</span>}
          <Icon name="chevronRight" size={16} />
        </button>
      ) : trend && <div className="home-history">{trend}</div>}
    </div>
  )
}
