import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppEntry, QueueChange, UpdateAgenda, UpdateInfo, UpdateMode, UpdateReservation, UpdateStatus
} from '@shared/types'
import {
  canBook, expectedDuration, inProgress, queueStartTimes, transferPreview, validReservation
} from '@shared/updateAgenda'
import { failureText, formatBytes, formatEta, formatSpeed, localTime, parseLocalTime } from '../format'
import { infoFor, updateInfoSource, type GameUpdateResult } from '../gameUpdateChecks'
import { iconUrl } from '../media'
import { useDownloadSpeed } from '../useDownloadSpeed'
import { showToast } from './toast'
import Select from './Select'
import Segmented from './Segmented'
import Icon from './Icon'
import './launcherHub.css'

interface CenterProps {
  apps: AppEntry[]
  currentId: string | null
  active: boolean
  back: () => void
  open: (id: string) => void
  check: (id: string, detail: boolean, fresh: boolean) => Promise<UpdateInfo | null>
  infos: Record<string, GameUpdateResult>
  statuses: Record<string, UpdateStatus>
  limit: number
}

const actionName = (mode?: UpdateMode) => mode === 'preDownload' ? '预下载' : '更新'
const size = (bytes?: number | null) => bytes == null ? '待确认' : formatBytes(bytes)

function Activity({ entry, status, open }: { entry: AppEntry; status: UpdateStatus; open: CenterProps['open'] }) {
  const speed = useDownloadSpeed(status)
  const percent = Math.floor(status.progress * 100)
  const time = speed > 0 && status.totalBytes > status.downloadedBytes
    ? (status.totalBytes - status.downloadedBytes) / speed : null
  const meter = status.work
  const pause = () => window.api.updateCancel(entry.id).catch(e => showToast(failureText(e, '暂停失败')))
  return <section className="panel hub-card">
    <div className="panel-head"><b>{entry.name} · {actionName(status.mode)}</b>
      <div className="page-actions"><button className="btn sm" onClick={() => open(entry.id)}>详情</button>
        {!(entry.addonId === 'identityv' && status.phase === 'extracting') &&
          <button className="btn sm" onClick={() => void pause()}>暂停</button>}</div>
    </div>
    <div className="panel-body draw-form">
      {status.mainProgress !== undefined && <>
        <div className="hub-line"><span>主体进度</span><b>{status.mainProgress * 100}%</b></div>
        <div className="draw-gauge"><i style={{ width: status.mainProgress * 100 + '%' }} /></div>
      </>}
      <div className="hub-line"><span>{status.message || '正在处理游戏资源…'}</span>
        <b>{!percent && !status.totalBytes && !meter ? '进行中' : percent + '%'}</b></div>
      <div className="progress"><div className={'progress-fill' + (!percent && !status.totalBytes && !meter ? ' setup-bar-indeterminate' : '')}
        style={{width: percent + '%'}} /></div>
      <div className="hub-line hint">
        {meter && <span>本阶段已处理 {meter.unit === 'items' ? meter.done + ' / ' + meter.total + ' 项'
          : size(meter.done) + ' / ' + size(meter.total)}</span>}
        {status.receivedBytes !== undefined && <span>本阶段接收 {size(status.receivedBytes)}</span>}
        {status.totalBytes > 0 && <span>资源进度 {size(status.downloadedBytes)} / {size(status.totalBytes)}</span>}
        {speed > 0 && <span>{formatSpeed(speed)}{time !== null && ' · 本阶段约 ' + formatEta(time)}</span>}
      </div>
    </div>
  </section>
}

interface EditorProps {
  entry: AppEntry
  info?: UpdateInfo
  status?: UpdateStatus
  initial?: UpdateAgenda['items'][number]
  submit: (update: QueueChange) => Promise<void>
  check: CenterProps['check']
  limit: number
  saving: boolean
}

function BookingEditor({ entry, info, status, initial, submit, check, limit, saving }: EditorProps) {
  const [kind, setKind] = useState<UpdateMode | undefined>(initial?.mode)
  const [when, schedule] = useState<UpdateReservation['when']>(initial?.when ?? 'queue')
  const [playing, play] = useState<UpdateReservation['playing']>(initial?.playing ?? 'wait')
  const [cap, setCap] = useState(String(initial?.limit ?? 2))
  const [speed, setSpeed] = useState(String(initial?.speed ?? (limit > 0 ? limit : 10)))
  const [buffer, reserve] = useState(String(initial?.buffer ?? 15))
  const [date, setDate] = useState(() => localTime(initial?.time || Date.now() + 2 * 3600000))
  const [reading, setReading] = useState(false)
  const [free, setFree] = useState<number | null>()
  const modes: UpdateMode[] = []
  if (info?.hasUpdate || (status?.phase === 'paused' && status.mode === 'update')) modes.push('update')
  if ((info?.preDownloadVersion && !info.preDownloadFinished) ||
    (status?.phase === 'paused' && status.mode === 'preDownload')) modes.push('preDownload')
  const mode = kind && modes.includes(kind) ? kind : modes[0] ?? 'update'
  const { bytes, remaining, footprint, reserve: peak, reused, uncertain } = transferPreview(info, mode)
  const eligible = canBook(entry.addonId) && info?.supported && modes.length > 0
  const busy = inProgress(status)
  const amount = Math.min(Number(speed), limit > 0 ? limit : Infinity)
  const input: UpdateReservation = {
    appId: entry.id, mode, when, time: when === 'queue' ? 0 : parseLocalTime(date), bytes,
    speed: amount, buffer: Number(buffer), playing, limit: Number(cap)
  }
  const valid = validReservation(input) && (when === 'queue' || input.time > Date.now())
  const duration = expectedDuration(input)
  const start = when === 'ready' ? input.time - duration : input.time
  const canRead = canBook(entry.addonId) && !busy
  useEffect(() => {
    let live = true
    if (canRead) void window.api.updateCapacity(entry.id).then(value => { if (live) setFree(value) })
      .catch(() => { if (live) setFree(null) })
    return () => { live = false }
  }, [entry.id, info, canRead])
  async function inspect() {
    setReading(true)
    try { await check(entry.id, true, true) }
    catch (e) { showToast(failureText(e, '无法检查这个游戏')) }
    finally { setReading(false) }
  }
  return <div className="panel-body draw-form">
    <div className="hub-line">
      <b>{info?.currentVersion || '当前版本未知'}　→　{(mode === 'preDownload' ? info?.preDownloadVersion : info?.latestVersion) || '待检查'}</b>
      <div className="page-actions">
        {modes.length > 1 && <Segmented options={modes.map(v => ({ label: actionName(v), value: v }))}
          value={mode} onChange={v => setKind(v as UpdateMode)} />}
        <button className="btn sm" disabled={busy || reading} onClick={() => void inspect()}>{reading ? '检查中…' : '详细检查'}</button>
      </div>
    </div>
    {!canBook(entry.addonId) ? <div className="hint">第三方启动器需要手动确认。请到更新详情操作。</div> :
      busy ? <div className="hint">任务正在进行，可在上方查看实时进度。</div> :
      !eligible ? <div className="hint">{info?.message || '暂未发现可预约的更新或预下载。'}</div> :
        <>
          <div className="hub-stats">
            <div><span>{remaining === undefined ? '公告包大小' : '预计还需下载'}</span><b>{size(bytes)}</b></div>
            <div><span>预计节省流量</span><b>{size(reused)}</b></div>
            <div><span>建议预留空间</span><b>{size(peak)}</b></div>
            <div><span>安装盘可用</span><b>{size(free)}</b></div>
          </div>
          <div className="hint">
            {footprint ? footprint.format + ' · ' + (mode === 'preDownload' ? '按剩余缓存估算。' :
              footprint.outputs !== undefined ? '按待下载和新文件总量保守预留，实际峰值取决于替换顺序。' :
                '缺少解压后大小，暂时无法估算峰值。') :
                info?.localReuseChecked ? '本游戏未提供足够的空间信息。' : '点「详细检查」核对已有资源。'}
            {uncertain && '最终校验可能需要补下载，流量仍有变化。'}
            {peak !== undefined && free != null && free < peak && <strong> 当前可用空间低于建议预留量。</strong>}
          </div>
          <div className="hub-fields">
            <label>执行时间<Select ariaLabel="执行时间" value={when} onChange={v => schedule(v as typeof when)}
              options={[{value:'queue',label:'空闲时立即执行'}, {value:'at',label:'定时开始'}, {value:'ready',label:'希望此时完成'}]} /></label>
            {when !== 'queue' && <label>{when === 'ready' ? '目标完成时间' : '最早开始时间'}<input className="input" value={date}
              placeholder="YYYY-MM-DD HH:mm" onChange={e => setDate(e.target.value)} /></label>}
            {when === 'ready' && <>
              <label>预计网速（MB/s）<input type="number" min=".01" step=".1" className="input" value={speed} onChange={e => setSpeed(e.target.value)} /></label>
              <label>预留处理时间（分钟）<input type="number" min="0" max="1440" className="input" value={buffer} onChange={e => reserve(e.target.value)} /></label>
            </>}
            <label>运行其他应用时<Select ariaLabel="运行其他应用时" value={playing} onChange={v => play(v as typeof playing)}
              options={[{value:'wait',label:'暂缓开始'}, {value:'limit',label:'临时限制下载速度'}, {value:'normal',label:'照常执行'}]} /></label>
            {playing === 'limit' && <label>临时总限速（MB/s）<input type="number" min=".01" step=".1" className="input"
              value={cap} onChange={e => setCap(e.target.value)} /></label>}
          </div>
          <div className="hint">
            {!valid ? when === 'ready' && bytes === undefined ? '缺少下载量，无法倒推时间。可改用定时开始。' : '请检查时间和数值。时间格式为 YYYY-MM-DD HH:mm。' :
              when === 'ready' && '按 ' + amount + ' MB/s 估计需 ' + formatEta(duration / 1000) + '，' +
              (start <= Date.now() ? '建议尽快开始。' : '单独执行时预计 ' + localTime(start) + ' 开始。') + '排队、实际网速和补下载会影响完成时间。'}
            {playing === 'limit' && ' 临时限速对启动器的所有下载生效，不会提高原有限速。'}
          </div>
          <div className="hub-line">
            <span className="hint">本游戏运行时始终等待。到点按当时可用版本执行。</span>
            <button className="btn primary" disabled={saving || !valid || reading}
              onClick={() => void submit({kind:'book', input})}>{initial ? '替换预约' : '加入队列'} · {actionName(mode)}</button>
          </div>
        </>}
  </div>
}

export default function UpdateCenter({ apps, currentId, active, check, back, open, infos, statuses, limit }: CenterProps) {
  const games = apps.filter(entry => entry.addonId)
  const [selection, select] = useState(currentId)
  const [agenda, update] = useState<UpdateAgenda>()
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState('')
  const [now, tick] = useState(Date.now)
  const version = useRef(0)
  const editor = useRef<HTMLElement>(null)
  const entry = games.find(app => app.id === selection) ?? games.find(app => infoFor(app, infos[app.id])?.hasUpdate) ?? games[0]
  const load = useCallback(async (change?: QueueChange) => {
    const seq = ++version.current
    if (change) setSaving(true)
    try {
      const snapshot = await window.api.updateQueue(change)
      if (seq === version.current) { update(snapshot); fail(''); tick(Date.now()) }
    } catch (e) { fail(failureText(e, change ? '无法修改预约' : '更新队列暂不可用')) }
    finally { if (change) setSaving(false) }
  }, [])
  useEffect(() => {
    if (!active) return
    const refresh = () => { void load() }
    const off = window.api.onQueueChanged(refresh)
    const running = window.api.onRunningChanged(refresh)
    refresh()
    const timer = window.setInterval(() => tick(Date.now()), 30000)
    return () => { ++version.current; off(); running(); clearInterval(timer) }
  }, [active, load, apps])
  const items = agenda?.items ?? []
  const times = queueStartTimes(items)
  const current = items.find(item => item.appId === entry?.id)
  const running = games.filter(g => inProgress(statuses[g.id]))
  return <div className="page hub-page">
    <div className="page-header">
      <div><h1 className="page-title">更新中心</h1>
        <p className="page-subtitle">到期后依次执行，驻留托盘时也能更新。退出后将在下次启动时继续。</p></div>
      <button className="btn ghost page-back" onClick={back}>
            <Icon name="chevronLeft" size={16} />返回主页</button>
    </div>
    <div className="page-body">
      {running.map(g => <Activity key={g.id} entry={g} status={statuses[g.id]} open={open} />)}
      {error && <div className="panel hub-header" role="alert">{error}<button className="btn sm" onClick={() => void load()}>重试</button></div>}
      {!!items.length && <section className="panel hub-card">
        <div className="panel-head"><b>我的队列 · {items.length}</b><span className="hint">连续设置完成时间会一起倒排</span></div>
        {items.map((task, i) => {
          const app = games.find(a => a.id === task.appId)
          const icon = iconUrl(app?.iconFile ?? null)
          const started = agenda?.active === task.token
          const description = started ? '正在执行' : task.hold || (times[i] > now ? localTime(times[i]) + ' 开始' :
            agenda?.playing && task.playing === 'wait' ? '等待退出应用' : running.length ? '等待前一项完成' : '等待空闲')
          const act = (kind: 'earlier'|'later'|'remove'|'resume'|'hold') => () => void load({kind, token:task.token})
          return <div className="hub-line hub-queue-item" key={task.token}>
            <span className="queue-index">{String(i+1).padStart(2, '0')}</span>
            {icon ? <img className="hub-icon" src={icon} alt="" /> : <span className="hub-icon placeholder"><Icon name="clock" size={20} /></span>}
            <div className="hub-identity"><b>{app?.name ?? '应用已移除'} · {actionName(task.mode)}</b>
              <span className="hint">{description}{task.when === 'ready' && ' · 希望 ' + localTime(task.time) + ' 完成'}</span></div>
            {!started && <div className="page-actions">
              {i > 0 && <button className="btn sm" disabled={saving} onClick={act('earlier')}>上移</button>}
              {i < items.length - 1 && <button className="btn sm" disabled={saving} onClick={act('later')}>下移</button>}
              {app && <button className="btn sm" onClick={() => { select(app.id); editor.current?.scrollIntoView({block:'nearest'}) }}>调整</button>}
              {app && <button className="btn sm" disabled={saving} onClick={act(task.hold ? 'resume' : 'hold')}>{task.hold ? '继续' : '暂停'}</button>}
              <button className="btn sm" disabled={saving} onClick={act('remove')}>移出</button>
            </div>}
          </div>
        })}
      </section>}
      {entry ? <section className="panel hub-card" ref={editor}>
        <div className="panel-head">
          <b>安排任务</b>
          <Select value={entry.id} ariaLabel="选择需要更新的游戏" options={games.map(app => {
            const info = infoFor(app, infos[app.id])
            return {value:app.id, label:app.name + (info?.hasUpdate ? ' · 可更新' :
              info?.preDownloadVersion && !info.preDownloadFinished ? ' · 可预下载' : '')}
          })} onChange={select} />
          <button className="btn sm" onClick={() => open(entry.id)}>游戏更新详情</button>
        </div>
        <BookingEditor key={JSON.stringify([entry.id, updateInfoSource(entry), current?.token])} entry={entry} info={infoFor(entry, infos[entry.id])}
          initial={current} status={statuses[entry.id]} check={check} submit={load} saving={saving} limit={limit} />
      </section> : <section className="panel empty"><div className="empty-icon"><Icon name="clock" size={26} /></div><div className="empty-title">还没有可更新的游戏</div>
        <p>给应用绑定游戏模块后，就能在这里安排更新和预下载。</p></section>}
    </div>
  </div>
}
