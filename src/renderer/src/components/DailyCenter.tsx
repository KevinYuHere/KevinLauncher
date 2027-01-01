import { useEffect, useRef, useState } from 'react'
import type { AppEntry } from '@shared/types'
import { dailyRoute, dailyRows, newCard, validDailyCard, type DailyCard, type DailyFacts, type DailyRow } from '@shared/dailyBoard'
import { reminderTime } from '@shared/dailyReminders'
import { failureText, localTime, parseLocalTime } from '../format'
import { iconUrl } from '../media'
import Segmented from './Segmented'
import Select from './Select'
import Checkbox from './Checkbox'
import Switch from './Switch'
import Icon from './Icon'
import { showToast } from './toast'
import { confirm } from './confirm'
import './launcherHub.css'

function until(at: number, now: number) {
  const m = Math.ceil((at - now) / 60000)
  if (m <= 0) return '已到期'
  if (m < 60) return m + ' 分钟'
  return Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + m % 60 + ' 分钟' : '')
}

function EditDaily({ row, close, save }: {
  row: Pick<DailyRow, 'card' | 'entry' | 'value'>; close: () => void; save: (card: DailyCard) => Promise<boolean>
}) {
  const { entry, card } = row
  const [draft, set] = useState(card)
  const [date, setDate] = useState(card.deadline ? localTime(card.deadline) : '')
  const [saving, busy] = useState(false)
  const [error, fail] = useState('')
  const [calibrate, changed] = useState(false)
  const [energy, setEnergy] = useState({ value: row.value ?? 0, capacity: card.energy?.capacity ?? 200, minutes: card.energy?.minutes ?? 8 })
  const submit = async () => {
    const goal = draft.goal.trim()
    const deadline = date.trim() ? parseLocalTime(date) : 0
    if (!Number.isFinite(deadline)) return fail('日期请使用 YYYY-MM-DD HH:mm')
    const next = { ...draft, label: draft.label.trim(), goal, deadline }
    if (draft.energy && calibrate) next.energy = { ...energy, at: Date.now() }
    if (!validDailyCard(next)) return fail('请检查名称、预计用时和体力数值。当前体力不能超过上限。')
    busy(true)
    if (await save(next)) close()
    busy(false)
  }
  const editor = useRef<HTMLElement>(null)
  useEffect(() => {
    editor.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return <section className="panel hub-editor" ref={editor}>
    <div className="panel-head"><b>{entry.name} · 日常设置</b><div className="page-actions">
      <button className="btn" disabled={saving} onClick={close}>取消</button>
      <button className="btn primary" disabled={saving} onClick={() => void submit()}>保存</button></div></div>
    <div className="panel-body draw-form">
      <div className="hub-fields daily-fields">
        <label>账号备注<input className="input" value={draft.label} maxLength={120} onChange={e => set({ ...draft, label: e.target.value })} /></label>
        <label>每日目标<input className="input" value={draft.goal} maxLength={80} onChange={e => set({ ...draft, goal: e.target.value })} /></label>
        <label>预计用时（分钟）<input className="input" type="number" min={1} max={1440} value={draft.minutes}
          onChange={e => set({ ...draft, minutes: Number(e.target.value) })} /></label>
        <label>额外截止时间（可选）<input className="input" placeholder="YYYY-MM-DD HH:mm" value={date} onChange={e => setDate(e.target.value)} /></label>
      </div>
      <Switch checked={!!draft.energy} label="推算体力回满时间" onChange={yes => {
        changed(true)
        set({ ...draft, energy: yes ? { ...energy, at: Date.now() } : undefined })
      }} />
      {draft.energy && <>
        <div className="hub-fields">{(['value','capacity','minutes'] as const).map((k,i) => <label key={k}>
          {['现在的体力','体力上限','恢复 1 点的分钟数'][i]}
          <input className="input" type="number" value={energy[k]} onChange={e => {
            changed(true); setEnergy({ ...energy, [k]: Number(e.target.value) })
          }} />
        </label>)}</div>
        <div className="hint">修改体力数值时重新计时，游戏内消耗后请重新校准。</div>
      </>}
      {error && <div role="alert">{error}</div>}
    </div>
  </section>
}

interface DailyProps {
  apps: AppEntry[]
  running: string[]
  active: boolean
  back: () => void
  launch: (id: string) => void
  reminder: (id: string) => void
}
export default function DailyCenter({ apps, running, active, back, launch, reminder }: DailyProps) {
  const [facts, update] = useState<DailyFacts[]>()
  const [mode, change] = useState('all')
  const [now, tick] = useState(Date.now)
  const [error, fail] = useState('')
  const [editing, edit] = useState<Pick<DailyRow, 'card'|'entry'|'value'>>()
  const [selected, select] = useState('')
  const [refresh, reload] = useState(0)
  const sources = JSON.stringify(apps.map(a => [a.id, a.addonId]))
  const previouslyRunning = useRef(running)
  const [finished, finish] = useState('')
  useEffect(() => {
    const closed = previouslyRunning.current.find(id => !running.includes(id) && apps.some(a => a.id === id))
    if (closed) finish(closed)
    previouslyRunning.current = running
  }, [running, apps])
  useEffect(() => {
    if (!active) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [active])
  useEffect(() => {
    if (!active) return
    let current = true
    const load = () => reload(i => i + 1)
    const off = window.api.onPlayTimeChanged(load)
    const changes = window.api.onGachaChanged(load)
    void window.api.dailyFacts().then(rows => {
      if (current) { update(rows); fail(''); tick(Date.now()) }
    }).catch(e => { if (current) fail(failureText(e, '日常数据暂不可用')) })
    return () => { current = false; off(); changes() }
  }, [active, refresh, sources])
  const save = async (id: string, card: DailyCard | {remove: string}) => {
    try {
      await window.api.editDailyCard(id, card)
      tick(Date.now())
      return true
    } catch (e) { showToast(failureText(e, '日常保存失败')); return false }
  }
  const remove = async ({entry,card}: DailyRow) => {
    if (!await confirm('移除「' + entry.name + '」的独立日常账号「' + card.label + '」及其目标和体力设置？')) return
    if (await save(entry.id, {remove:card.key})) edit(undefined)
  }
  const all = dailyRows(apps, facts ?? [], running, now)
  const visible = all.filter(row => row.visible)
  const todo = visible.filter(row => !row.done)
  const completed = visible.length - todo.length
  const remainingMinutes = todo.reduce((sum, { card }) => sum + card.minutes, 0)
  const list = mode === 'manage' ? all : mode === 'quick' ? dailyRoute(visible, 20) : mode === 'todo' ? todo : visible
  const adding = apps.find(a => a.id === selected) ?? apps[0]
  const next = todo.find(x => x.entry.id !== finished && !x.active)
  return <div className="page hub-page">
    <div className="page-header"><div><h1 className="page-title"><span className="page-heading">日常中心</span><span className="page-context">{localTime(now).slice(0, 10)}</span></h1>
      <p className="page-subtitle">按体力回满、目标截止和每日重置时间排序</p>
    </div><button className="btn ghost page-back" onClick={back}>
            <Icon name="chevronLeft" size={16} />返回主页</button></div>
    <div className="page-body">
      <section className="panel hub-header daily-overview">
        <div className="daily-summary" aria-live="polite">
          <div className="hub-count">{completed} <small>/ {visible.length}</small></div>
          <div className="daily-tally">
            <div><span>今日已完成</span>
              {remainingMinutes > 0 && <span className="hint">剩余约 {remainingMinutes} 分钟</span>}
            </div>
            <div className="draw-gauge" aria-hidden="true"><i style={{ width: (visible.length ? completed / visible.length * 100 : 0) + '%' }} /></div>
          </div>
        </div>
        <Segmented value={mode} onChange={value => { change(value); edit(undefined) }} options={[
          { value:'all', label:'全部' }, { value:'todo', label:'待办' }, { value:'quick', label:'只有 20 分钟' }, { value:'manage', label:'管理' }
        ]} />
      </section>
      {error && <div className="panel hub-header" role="alert">{error}<button className="btn sm" onClick={() => reload(n => n + 1)}>重试</button></div>}
      {finished && next && <div className="panel hub-header">
        <b>接下来玩《{next.entry.name}》？</b><div className="page-actions">
          <button className="btn" onClick={() => finish('')}>稍后</button>
          <button className="btn primary" onClick={() => { finish(''); launch(next.entry.id) }}>启动游戏</button></div>
      </div>}
      {mode === 'manage' && adding && <section className="panel hub-header">
        <span className="hint">运行按应用记录，目标按账号勾选。</span>
        <Select ariaLabel="选择应用" value={adding.id} options={apps.map(a => ({value:a.id, label:a.name}))} onChange={select} />
        <button className="btn" onClick={() => edit({ entry: adding, card: newCard('manual-' + crypto.randomUUID(), '新账号'), value:null })}>
          <Icon name="plus" size={16} />添加独立账号
        </button>
      </section>}
      {editing && <EditDaily key={editing.entry.id + editing.card.key} row={editing} close={() => edit(undefined)}
        save={card => save(editing.entry.id, card)} />}
      {!facts && !error && <div className="panel empty">正在整理本机记录…</div>}
      {facts && !list.length && <div className="panel empty">
        <div className="empty-icon"><Icon name={!visible.length ? 'plus' : todo.length ? 'clock' : 'check'} size={26} /></div>
        <div className="empty-title">{!visible.length ? '选择要一起管理的游戏' :
          mode === 'quick' && todo.length ? '剩余目标预计都超过 20 分钟' : '今天的日常都完成了'}</div>
        {!visible.length && <button className="btn" onClick={() => change('manage')}>管理应用</button>}</div>}
      {facts && <div className="hub-grid daily-grid">{list.map(row => {
        const { entry, card, value, done, played, fullAt } = row
        const icon = iconUrl(entry.iconFile)
        const persist = (patch: Partial<DailyCard>) => void save(entry.id, { ...card, ...patch })
        return <section className="panel hub-card" data-done={done} key={JSON.stringify([entry.id,card.key])}>
          <div className="panel-head">
            {icon ? <img className="hub-icon" src={icon} alt="" /> : <span className="hub-icon placeholder"><Icon name="clock" size={20} /></span>}
            <div className="hub-identity"><b title={entry.name}>{entry.name}</b><span className="hint" title={card.label}>{card.label}</span></div>
            {mode === 'manage' ? <Switch checked={row.visible} label="显示" onChange={yes => persist({hidden: !yes})} /> :
              <button className="btn sm" disabled={row.active} onClick={() => launch(entry.id)}>
                {!row.active && <Icon name="play" size={14} />}{row.active ? '运行中' : '启动'}
              </button>}
          </div>
          <div className="panel-body draw-form">
            <div className="hub-line daily-goal">
              <Checkbox checked={done} onChange={v => persist({ doneAt:v ? Date.now() : 0 })} label={card.goal} />
              <span className="hint"><Icon name="clock" size={14} />{card.minutes} 分钟</span>
            </div>
            {card.energy && value !== null && fullAt !== null && <div className="daily-energy">
              <div className="hub-line"><b>体力 {value} / {card.energy.capacity}</b>
                <span>{fullAt <= now ? '已回满' : until(fullAt, now) + '后回满'}</span></div>
              <div className="draw-gauge"><i style={{ width: value * 100 / card.energy.capacity + '%' }} /></div>
              <span className="hint">本地推算 · {localTime(card.energy.at)} 校准</span>
            </div>}
            {!!card.deadline && <div className="hub-line daily-deadline">
              <time dateTime={new Date(card.deadline).toISOString()}>{localTime(card.deadline)} 截止</time>
              <b>{card.deadline > now ? '还剩 ' : ''}{until(card.deadline, now)}</b>
            </div>}
            <div className="hub-line hub-footer"><span className="hint">{played ? '本游戏日已运行' : row.unavailable ? '部分数据不可用' : '本游戏日未运行'}
              {' · ' + reminderTime(entry.dailyReminder?.reset ?? 0) + ' 重置'}</span>
              <button className="btn sm ghost" onClick={() => edit(row)}><Icon name="pencil" size={14} />调整</button>
            </div>
            {mode === 'manage' && <div className="page-actions">
              <button className="btn sm" onClick={() => reminder(entry.id)}>每日提醒与重置时间</button>
              {card.key.startsWith('manual-') && <button className="btn sm ghost" onClick={() => void remove(row)}>移除独立账号</button>}
            </div>}
          </div>
        </section>
      })}</div>}
    </div>
  </div>
}
