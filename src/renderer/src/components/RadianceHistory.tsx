import { useEffect, useState } from 'react'
import type { GachaPoolStat, GachaRecordPage } from '@shared/types'
import { advanceRadiance, confirmedStreak, smallPityUpChance, type GoldEvent, type RadianceState } from '@shared/drawRules'
import { failureText } from '../format'

const names = { win: '普通命中', miss: '歪了', radiance: '捕获明光', guaranteed: '大保底' }
const initial = { radiance: 3, guaranteed: false, bigRun: 0 }
type ConfirmedState = RadianceState & { bigRun?: number }

/** User-labelled outcomes only. An UP flag alone cannot identify the animation. */
export default function RadianceHistory({ appId, pool, current, apply }: {
  appId: string; pool?: GachaPoolStat; current: ConfirmedState; apply: (state: ConfirmedState) => void
}) {
  const [open, expand] = useState(false)
  const [base, reset] = useState(initial)
  const [sequence, setSequence] = useState<GoldEvent[]>([])
  const [offset, more] = useState(0)
  const [page, setPage] = useState<GachaRecordPage>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!open || !pool) return
    let live = true
    setPage(undefined)
    fail('')
    void window.api.gachaPage(appId, pool.group, false, offset, pool.topRank).then(value => {
      if (live) setPage(value)
    }).catch(e => { if (live) fail(failureText(e, '暂时无法读取五星记录')) })
    return () => { live = false }
  }, [appId, open, pool?.group, pool?.topRank, pool?.count, offset])
  const state = sequence.reduce<RadianceState>(advanceRadiance, base)
  const bigRun = confirmedStreak(base.bigRun, sequence)
  const options: GoldEvent[] = state.guaranteed ? ['guaranteed'] :
    state.radiance >= 9 ? ['radiance'] : ['win', 'miss', 'radiance']
  const start = (s: ConfirmedState) => {
    reset({radiance:s.radiance,guaranteed:s.guaranteed,bigRun:s.bigRun ?? 0})
    setSequence([])
  }
  return <details onToggle={event => expand(event.currentTarget.open)}>
    <summary>用出金顺序推算明光计数</summary>
    {open && <div className="draw-form">
      <div className="hint">只计角色活动祈愿。请从 5.0 起或上一次确认的状态开始，按时间从早到晚补入每一金。导出记录不含明光动画。</div>
      <div className="page-actions">
        <button className="btn sm" onClick={() => start(initial)}>从初始值 3 开始</button>
        <button className="btn sm" onClick={() => start(current)}>从上方状态开始</button>
      </div>
      {page && page.records.length > 0 && <details><summary>查看这个账号的五星记录</summary>
        <div className="draw-events">
          {[...page.records].reverse().map(r => <div className="hub-line" key={r.id}>
            <span className="hint">{r.time.slice(0,10)}</span><b>{r.itemName}</b>
            {r.isUp !== undefined && <span>{r.isUp ? 'UP' : '非 UP'}</span>}
          </div>)}
        </div>
        {page.matched > page.limit && <div className="page-actions">
          <button className="btn sm" disabled={page.offset + page.limit >= page.matched} onClick={() => more(offset + page.limit)}>更早</button>
          <button className="btn sm" disabled={!offset} onClick={() => more(offset - page.limit)}>更近</button>
        </div>}
      </details>}
      {error && <div role="alert">{error}</div>}
      <div className="draw-note">起点 {base.radiance} · {base.guaranteed ? '大保底' : '小保底'}
        {!!sequence.length && <div className="hint">{sequence.map(v => names[v]).join(' → ')}</div>}</div>
      <div className="page-actions">
        {options.map(v => <button key={v} className="btn sm" onClick={() => setSequence([...sequence,v])}>{names[v]}</button>)}
        <button className="btn sm ghost" disabled={!sequence.length} onClick={() => setSequence(sequence.slice(0,-1))}>撤销</button>
      </div>
      <b>计数 {state.radiance} · {state.guaranteed ? '下一金为大保底' :
        '下一金命中率 ' + (smallPityUpChance(state.radiance) * 100).toFixed(1) + '%'}</b>
      <span className="hint">连续 {bigRun} 次靠大保底拿到 UP。只有已拿到的 UP 计入连续次数。</span>
      <button className="btn" onClick={() => apply({...state, bigRun})}>将计数和保底带入规划</button>
    </div>}
  </details>
}
