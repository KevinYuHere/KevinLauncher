import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react'
import Icon from './Icon'
import ScrollText from './ScrollText'
import type { AppEntry, PlayTimeDay, PlayTimeTotals } from '@shared/types'
import { failureText, playTimeParts as duration } from '../format'

interface PlayTimeViewProps {
  entry: AppEntry
  onBack: () => void
}

const DAYS = 371
const SUMMARY = [
  ['totalSec', '总时长'], ['todaySec', '今日'], ['weekSec', '近 7 天'], ['monthSec', '近 30 天']
] as const

export default function PlayTimeView({ entry, onBack }: PlayTimeViewProps): ReactElement {
  const [totals, setTotals] = useState<PlayTimeTotals | null>(null)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<PlayTimeDay | null>(null)

  useEffect(() => {
    let active = true
    let request = 0
    const refresh = (): void => {
      const current = ++request
      void window.api.playTimeSummary(entry.id, DAYS).then((next) => {
        if (!active || request !== current) return
        setTotals(next)
        setError('')
        setSelected((selected) => next.daily.find((day) => day.date === selected?.date) ?? null)
      }).catch((failure: unknown) => {
        if (active && request === current) {
          setError(failureText(failure, '读取使用时长失败。请稍后重试。若仍失败，请重启启动器后再打开本页。'))
        }
      })
    }
    const unsubscribe = window.api.onPlayTimeChanged(refresh)
    refresh()
    return () => {
      active = false
      unsubscribe()
    }
  }, [entry.id])

  const daily = totals?.daily
  const calendar = useMemo(() => {
    if (!daily?.length) return null
    const offset = new Date(`${daily[0].date}T00:00:00`).getDay()
    const weeks = Math.ceil((offset + daily.length) / 7)
    const max = Math.max(0, ...daily.map(day => day.sec))
    const months = daily.flatMap(({ date }, index) => {
      if (!date.endsWith('-01')) return []
      const column = 1 + Math.floor((offset + index) / 7)
      return [{ date, column, month: Number(date.slice(5, 7)) }]
    })
    return { offset, weeks, months, max }
  }, [daily])

  const selectDate = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!daily?.length) return
    const last = daily.length - 1
    const index = selected ? daily.findIndex(day => day.date === selected.date) : last
    const moves: Record<string, number> = {
      ArrowUp: index - 1, ArrowDown: index + 1, ArrowLeft: index - 7, ArrowRight: index + 7, Home: 0, End: last
    }
    const target = moves[event.key]
    if (target === undefined) return
    event.preventDefault()
    const next = Math.max(0, Math.min(last, target))
    setSelected(daily[next])
    event.currentTarget.querySelector(`[data-day="${next}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <div className="page playtime-page">
      <div className="page-header">
        <div>
          <h1 className="page-title"><span className="page-heading">使用时长</span><ScrollText className="page-context" text={entry.name} revealOnFocus /></h1>
          <p className="page-subtitle" role={error ? 'alert' : undefined}>
            {error || (!totals ? '正在读取使用时长…' : !totals.totalSec ? '暂无使用记录' :
              daily?.length ? `${daily[0].date} 至 ${daily[daily.length - 1].date}` : '累计 ' + duration(totals.totalSec).join(' '))}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn ghost page-back" onClick={onBack}>
            <Icon name="chevronLeft" size={16} />
            {entry.archivedAt ? '返回档案馆' : '返回主页'}
          </button>
        </div>
      </div>

      <div className="page-body">
        <div className="stat-grid">
          {SUMMARY.map(([key, label]) => {
            const [amount, unit] = duration(totals?.[key] ?? 0)
            return (
              <div key={key} className="stat-card">
                <div className="stat-label">{label}</div>
                <div className="stat-value">
                  {totals ? <>{amount} <small>{unit}</small></> : '—'}
                </div>
              </div>
            )
          })}
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">每日使用时长</div>
            <div className="hm-legend" role="group" aria-label="使用时长从少到多">
              <span>少</span>
              {[0, 1, 2, 3, 4].map(level => <span key={level} className="hm-cell" data-level={level} />)}
              <span>多</span>
            </div>
          </div>
          <div className="panel-body">
            {calendar && daily && (
              <div className="heatmap-wrap">
                <div className="heatmap" role="group" tabIndex={0} onKeyDown={selectDate}
                  aria-label="近一年每日使用时长。左右键按周切换，上下键按天切换"
                  style={{ '--hm-weeks': calendar.weeks } as CSSProperties}>
                  <div className="hm-months" aria-hidden="true">
                    {calendar.months.map(({ date, column, month }) => (
                      <span key={date} style={{ gridColumn: column, justifySelf: column > calendar.weeks - 2 ? 'end' : 'start' }}>
                        {month}<span className="hm-month-unit"> 月</span>
                      </span>
                    ))}
                  </div>
                  {['一', '三', '五'].map((label, index) =>
                    <span key={label} className="hm-weekday" aria-hidden="true" style={{ gridRow: index * 2 + 3 }}>{label}</span>
                  )}
                  <div className="hm-days" aria-hidden="true">
                    {daily.map((day, index) => {
                      const ratio = day.sec / Math.max(1, calendar.max)
                      const level = ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : ratio > 0 ? 1 : 0
                      return <div key={day.date} data-day={index} data-level={level}
                        className={`hm-cell${selected?.date === day.date ? ' selected' : ''}`}
                        style={index === 0 ? { gridRowStart: calendar.offset + 1 } : undefined}
                        onPointerEnter={() => setSelected(day)} />
                    })}
                  </div>
                </div>
              </div>
            )}
            <div className="hm-selected" aria-live="polite">
              <Icon name="clock" size={16} />
              {selected ? (
                <span>{selected.date} · 当天使用 <b>{duration(selected.sec).join(' ')}</b></span>
              ) : !totals ? (error ? '暂无可用统计' : '正在整理记录…') : !calendar?.max ? (
                '近一年还没有使用记录，运行应用后会在这里显示。'
              ) : '移到方格上或用方向键查看当天时长'}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
