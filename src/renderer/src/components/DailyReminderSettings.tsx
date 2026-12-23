import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { isQuiet, reminderTime, urgentMinute,
  type DailyReminder, type ReminderCommand, type ReminderOptions, type ReminderReason, type ReminderSnapshot
} from '@shared/dailyReminders'
import Row from './KevinHudRow'
import CopyPanel from './KevinHudCopySettings'
import Collapse from './Collapse'
import Select from './Select'
import Switch from './Switch'
import { showToast } from './toast'

const labels: Record<ReminderReason, string> = {
  disabled: '未开启', played: '今天已运行', skipped: '今天已跳过', sent: '已向 Windows 提交通知',
  scheduled: '等待提醒时间', paused: '提醒已暂停', quiet: '静默结束后补提醒', playing: '退出其他游戏后补提醒',
  starting: '正在确认启动结果', locked: '解锁后补提醒', ready: '即将向 Windows 提交通知',
  snoozed: '已稍后提醒', unknown: '使用时长无法读取，暂缓提醒', failed: 'Windows 通知提交失败，稍后自动重试'
}
const options = (length: number, unit: string) => Array.from({ length }, (_, i) =>
  ({ value: String(i), label: String(i).padStart(2, '0') + ' ' + unit }))
const hours = options(24, '时')
const minutes = options(60, '分')
const presets = [
  { value: '15', label: '15 分钟' }, { value: '30', label: '30 分钟' },
  { value: '60', label: '1 小时' }, { value: '120', label: '2 小时' }, { value: 'custom', label: '自定义' }
]

export default function DailyReminderSettings({ id, onSelect, onHome }: {
  id: string
  onSelect: (id: string) => void
  onHome: (id: string) => void
}): ReactElement {
  const [data, setData] = useState<ReminderSnapshot>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copy, setCopy] = useState(false)
  const [source, setSource] = useState('')
  const [custom, setCustom] = useState(false)
  const [common, setCommon] = useState(false)
  const [all, setAll] = useState(false)
  const revision = useRef(0)
  const refresh = useCallback(() => {
    const seq = ++revision.current
    void window.api.reminderStatus().then(snapshot => {
      if (seq === revision.current) { setData(snapshot); setError('') }
    }, e => { if (seq === revision.current) setError((e as Error).message) })
  }, [])
  useEffect(() => {
    refresh()
    const off = window.api.onReminder(event => { if (event.kind === 'refresh') refresh() })
    const offApps = window.api.onAppsChanged(refresh)
    return () => { ++revision.current; off(); offApps() }
  }, [refresh])

  const edit = (command: ReminderCommand): void => {
    if (busy) return
    setBusy(true)
    const seq = ++revision.current
    void window.api.editReminder(command).then(snapshot => {
      if (seq === revision.current) setData(snapshot)
      if (command.kind === 'copy') {
        setCustom(false)
        setCopy(false)
        showToast('已复制每日提醒设置')
      }
      if (command.kind === 'test') showToast('已向 Windows 提交测试通知，请查看系统通知')
    }, e => showToast((e as Error).message)).finally(() => setBusy(false))
  }

  const item = data?.apps.find(app => app.id === id)
  if (!item || !data || error) return <Row name="每日提醒" desc={error || '正在读取提醒设置…'}>
    {error && <button className="btn sm ghost" onClick={refresh}>重试</button>}
  </Row>

  const { rule } = item
  const global = data.options
  const setRule = (patch: Partial<DailyReminder>) => edit({ kind: 'settings', id, patch })
  const setGlobal = (patch: Partial<ReminderOptions>) => edit({ kind: 'options', patch })
  const enabled = data.apps.filter(app => app.rule.enabled)
  const sources = data.apps.filter(app => app.id !== id && app.configured)
  const selected = sources.find(app => app.id === source) ?? sources[0]
  const time = (label: string, value: number, save: (minutes: number) => void) => (
    <div className="reminder-time">
      <Select ariaLabel={label + '小时'} disabled={busy} value={String(Math.floor(value / 60))} options={hours}
        onChange={hour => save(Number(hour) * 60 + value % 60)} />
      <Select ariaLabel={label + '分钟'} disabled={busy} value={String(value % 60)} options={minutes}
        onChange={minute => save(value - value % 60 + Number(minute))} />
    </div>
  )
  const customLead = custom || !presets.some(p => p.value === String(rule.lead))
  const status = (app: typeof item) => {
    if (app.reason === 'sent' && app.nextAutomatic) {
      const next = new Date(app.nextAutomatic)
      return '已提交通知，未运行将在 ' + reminderTime(next.getHours() * 60 + next.getMinutes()) + ' 再提醒'
    }
    return labels[app.reason] + (app.reason === 'snoozed'
      ? ' · ' + new Date(app.due).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '')
  }
  const summary = (app: typeof item) => reminderTime(app.rule.at) + ' 提醒 · ' + reminderTime(app.rule.reset) + ' 重置'
  const actions = (app: typeof item) => <>
    {app.rule.enabled && app.reason !== 'played' && (app.reason !== 'sent' || !!app.nextAutomatic) &&
      <button className="btn sm ghost" disabled={busy} onClick={() =>
        edit({ kind: app.reason === 'skipped' ? 'undo' : 'skip', id: app.id })}>
        {app.reason === 'skipped' ? '撤销跳过' : '今天跳过'}</button>}
    {app.canSnooze && <button className="btn sm ghost" disabled={busy} onClick={() => edit({ kind: 'snooze', id: app.id })}>
      15 分钟后再提醒</button>}
  </>
  const commonSwitch = (name: string, desc: string, key: keyof Omit<ReminderOptions, 'from' | 'until'>) => (
    <Row name={name} desc={desc}><Switch title={name} checked={global[key]} disabled={busy}
      onChange={value => setGlobal({ [key]: value })} /></Row>
  )
  return <div className="daily-reminders">
    <Row name="每日提醒" desc={rule.enabled ? status(item) + ' · ' + summary(item) :
      '到点仍没有本应用的运行记录时，发送 Windows 通知。隐藏主页时长卡片不影响提醒。'}>
      {actions(item)}
      <Switch title="每日提醒" checked={rule.enabled} disabled={busy} onChange={enabled => setRule({ enabled })} />
    </Row>
    <CopyPanel appName={item.name} category="每日提醒" panelId="daily-reminder-copy"
      emptyMessage="还没有其他应用配置过每日提醒。" state={{
      open: copy, loading: false, applying: busy, error: '', notice: '复制开关、时间和临近重置规则，保留本应用的当天记录。',
      sources: sources.map(app => ({ id: app.id, name: app.name + (app.rule.enabled ? ' · ' + summary(app) : ' · 已关闭') })),
      selectedId: selected?.id ?? ''
    }} actions={{
      onToggle: () => setCopy(!copy), onSelect: setSource, onReload: refresh,
      onApply: () => selected && edit({ kind: 'copy', id, sourceId: selected.id })
    }} />
    <Collapse open={rule.enabled}>
      <Row name="提醒时间" desc={isQuiet(global, rule.at) ? '当前时间在静默时段内，普通提醒会推迟。' :
        '按本机时间每天发送一次普通提醒。启动器退出后，下次打开会补提醒。'}>
        {time('提醒时间', rule.at, at => setRule({ at }))}
      </Row>
      <Row name="每日重置时间" desc="从这一刻开始算新的一天。只影响本应用的提醒。">
        {time('重置时间', rule.reset, reset => setRule({ reset }))}
      </Row>
      <Row name="临近重置时提醒我" desc="到时仍未运行，即使已收到普通提醒，也会再发一次 Windows 通知。玩其他游戏或处于静默时段时也会提醒。">
        <Switch title="临近重置时提醒我" disabled={busy} checked={rule.urgent} onChange={urgent => setRule({ urgent })} />
      </Row>
      <Collapse open={rule.urgent}>
        <Row name="提前多久提醒" desc={'每天 ' + reminderTime(rule.reset) + ' 重置，' +
          reminderTime(urgentMinute(rule)) + ' 提醒。与普通提醒同时到期时合并为一条。'}>
          <Select ariaLabel="提前多久提醒" value={customLead ? 'custom' : String(rule.lead)} disabled={busy}
            options={presets} onChange={v => { setCustom(v === 'custom'); if (v !== 'custom') setRule({ lead: Number(v) }) }} />
        </Row>
        {customLead && <Row name="自定义提前时间" desc="可提前 1 分钟至 23 小时 59 分钟。">
          {time('提前时间', rule.lead, lead => setRule({ lead }))}
        </Row>}
      </Collapse>
    </Collapse>
    <Row name="Windows 通知" desc="系统通知设置可能影响横幅显示。测试不会占用今天的提醒次数。">
      <button className="btn sm ghost" disabled={busy} onClick={() => edit({ kind: 'test', id })}>发送测试通知</button>
    </Row>
    <Collapse open={common} header={<Row name="所有应用通用" desc={global.paused ? '全部提醒已暂停' :
      '未发出的提醒一直保留。连续错过多天，每款应用只补一条。'}>
      <button className="btn sm ghost" aria-expanded={common} onClick={() => setCommon(!common)}>{common ? '收起' : '调整设置'}</button>
    </Row>}>
      {commonSwitch('暂停所有提醒', '恢复后重新检查，已运行的应用不再提醒。', 'paused')}
      {commonSwitch('游戏中免打扰', '运行其他内置游戏、扩展游戏或开启了提醒的应用时暂缓。', 'deferPlaying')}
      {commonSwitch('静默时段', '静默和游戏中免打扰都结束后，才补发普通提醒。', 'quiet')}
      {global.quiet && <>
        <Row name="静默开始">{time('静默开始', global.from, from => setGlobal({ from }))}</Row>
        <Row name="静默结束" desc={global.until < global.from ? '次日结束' : '当天结束'}>
          {time('静默结束', global.until, until => setGlobal({ until }))}</Row>
      </>}
      {commonSwitch('通知中显示应用名', '关闭时只显示数量。', 'showNames')}
      {commonSwitch('在启动器内同时提示', '当启动器在前台时，额外显示一条提示。', 'toast')}
    </Collapse>
    <Collapse open={all} header={<Row name="今日提醒" desc={'已开启 ' + enabled.length + ' 款应用。手机游玩或从桌面直接启动可能无法识别。'}>
      <button className="btn sm ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '收起' : '查看全部'}</button>
    </Row>}>
      {enabled.map(app => <Row key={app.id} name={app.name} desc={status(app) + ' · ' + summary(app)}>
        {actions(app)}
        <button className="btn sm ghost" onClick={() => onHome(app.id)}>去主页</button>
        {app.id !== id && <button className="btn sm ghost" onClick={() => onSelect(app.id)}>查看设置</button>}
      </Row>)}
      {!enabled.length && <Row name="还没有开启每日提醒的应用" desc="可从上方开启，或复制其他应用的设置。" />}
    </Collapse>
  </div>
}
