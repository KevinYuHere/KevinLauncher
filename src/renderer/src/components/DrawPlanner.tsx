import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AppEntry, GachaPoolStat } from '@shared/types'
import { drawPlanIssue, prepareDrawForecast, drawRules, seedPlan, selectPlan, validPlan, type DrawPlan, type drawForecast } from '@shared/drawPlan'
import {
  discountCount, discountLimit, drawResources, featuredPercent, firstAwardUsed, hasFate, isBoard, isReplay, matchesDrawRule,
  radianceChance, smallPityUpChance, targetWeaponChance, urgentEarned, weaponEvent, weaponTableEnd
} from '@shared/drawRules'
import { drawAxisTicks, failureText, probabilityScale } from '../format'
import InlineEdit from './InlineEdit'
import RadianceHistory from './RadianceHistory'
import Select from './Select'
import Segmented from './Segmented'
import Switch from './Switch'

export function percent(value: number): string {
  if (value >= 1) return '100%'
  if (value <= 0) return '0%'
  if (value < 0.0001) return '<0.01%'
  if (value > 0.9999) return '>99.99%'
  return (value * 100).toFixed(2) + '%'
}

function chanceRange(low: number, high: number) {
  const start = percent(low), end = percent(high)
  return start === end ? start : start + '–' + end
}

function ProbabilityChart({ forecast, unit }: { forecast: ReturnType<typeof drawForecast>; unit: string }) {
  const [mode, setMode] = useState('mass')
  const [cursor, setCursor] = useState<number>()
  const { max, pmf, cdf, budget, p50 } = forecast
  const id = useId()
  const index = Math.min(max, cursor ?? (budget || pmf[0] ? budget : (p50 < 0 ? max : p50)))
  const graph = useRef<SVGSVGElement>(null)
  const [width, resize] = useState(650)
  useLayoutEffect(() => {
    const svg = graph.current!
    const observer = new ResizeObserver(([entry]) => {
      const px = Math.round(entry.contentRect.width)
      if (px > 0) resize(Math.max(255, Math.min(px, 900)))
    })
    observer.observe(svg)
    return () => observer.disconnect()
  }, [])
  const left = 54, right = width - 18, bottom = 194
  const x = (n: number) => left + n * (right - left) / Math.max(1, max)
  const values = mode === 'mass' ? pmf : cdf
  const peak = useMemo(() => mode === 'cdf' ? 1 :
    probabilityScale(values.reduce((largest, value) => Math.max(largest, value), 0)), [mode, values])
  const y = (v: number) => bottom - v * 162 / peak
  const path = useMemo(() => Array.from(values, (v, i) =>
    (i ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(v).toFixed(2)).join(' '), [values, width, peak, max])
  const current = index === 0 ? (pmf[0] ? '仅用加急十连' : '尚未抽取') : '第 ' + index + ' ' + unit
  const exact = percent(pmf[index]), total = percent(cdf[index])
  const showBudget = budget > 0 && budget <= max
  const steps = width < 400 ? 3 : width < 650 ? 5 : 6
  return <section className="panel draw-chart">
    <div className="panel-head">
      <b>达成目标的概率</b>
      <Segmented value={mode} options={[{ value: 'mass', label: '概率分布' }, { value: 'cdf', label: '累计概率' }]}
        onChange={setMode} />
    </div>
    <div className="panel-body">
      {forecast.timingGap > 0 && <p className="hint">以下曲线、均值及分位数按最晚第 80 抽出下一金计算。</p>}
      <div className="draw-readout chart-values">
        <b>{current}</b>
        <span>恰好达成 <b>{exact}</b></span>
        <span>累计达成 <b>{total}</b></span>
      </div>
      <svg ref={graph} viewBox={'0 0 ' + width + ' 224'} role="slider" tabIndex={0} aria-label="移动查看各抽达成概率"
        aria-valuemin={0} aria-valuemax={max} aria-valuenow={index}
        aria-valuetext={current + '，恰好达成 ' + exact + '，累计达成 ' + total}
        onKeyDown={e => {
          const positions: Record<string, number> = {
            ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
            PageDown: index - 10, PageUp: index + 10, Home: 0, End: max
          }
          if (!Object.hasOwn(positions, e.key)) return
          e.preventDefault()
          setCursor(Math.min(max, Math.max(0, positions[e.key])))
        }}
        onPointerLeave={() => setCursor(undefined)}
        onPointerMove={e => {
          const bounds = e.currentTarget.getBoundingClientRect()
          setCursor(Math.max(0, Math.min(max, Math.round(((e.clientX - bounds.left) / bounds.width * width - left) * max / (right - left)))))
        }}>
        <defs><linearGradient id={id} x2="0%" y2="100%">
          <stop stopColor="var(--draw-ink)" stopOpacity=".38" />
          <stop offset="1" stopColor="var(--draw-ink)" stopOpacity=".025" />
        </linearGradient></defs>
        {[0, .25, .5, .75, 1].map(t => <g key={t}>
          <line x1={left} x2={right} y1={y(t * peak)} y2={y(t * peak)} stroke="currentColor"
            opacity={t ? '.17' : '.35'} strokeDasharray={t ? '3 5' : undefined} />
          <text x={left - 10} y={y(t * peak) + 4} textAnchor="end">{Number((t * peak * 100).toPrecision(3))}%</text>
        </g>)}
        {drawAxisTicks(max, steps).map(n =>
          <text key={n} x={x(n)} y="216" textAnchor="middle">{n}</text>)}
        <path d={path + 'L' + x(max) + ' ' + bottom + 'L' + left + ' ' + bottom + 'Z'} fill={'url(#' + id + ')'} />
        <path d={path} stroke="var(--draw-ink)" fill="none" strokeWidth="2.25" strokeLinejoin="round" />
        {showBudget && <g>
          <line x1={x(budget)} x2={x(budget)} y1="20" y2={bottom} stroke="currentColor" strokeDasharray="4 3" />
          <text x={x(budget)} textAnchor={budget < max / 2 ? 'start' : 'end'} y="13">预算 {budget} {unit}</text>
        </g>}
        {index !== budget || !showBudget ? (
          <line x1={x(index)} x2={x(index)} y1="28" y2={bottom} stroke="currentColor" opacity=".5" />
        ) : null}
        <circle cx={x(index)} cy={y(values[index])} r="8" fill="var(--draw-ink)" opacity=".22" />
        <circle cx={x(index)} cy={y(values[index])} r="4" fill="var(--draw-ink)" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <div className="draw-readout chart-stats">
        <span>{forecast.completion < 1 ? '成功时平均' : '平均'} <b>{forecast.mean.toFixed(1)} {unit}</b></span>
        {p50 > 0 && <span>50% <b>{p50} {unit}</b></span>}
        {forecast.p90 > 0 && <span>90% <b>{forecast.p90} {unit}</b></span>}
        {forecast.p95 > 0 && <span>95% <b>{forecast.p95} {unit}</b></span>}
        {forecast.completion < 1 && <span>用完所有机会仍未达成 {percent(1 - forecast.completion)}</span>}
        {forecast.unbounded && <span>无固定上限，横轴显示至累计 99.999%</span>}
      </div>
    </div>
  </section>
}

type NumberKey = { [K in keyof DrawPlan]-?: NonNullable<DrawPlan[K]> extends number ? K : never }[keyof DrawPlan]
const savedFate = (p?: DrawPlan) => !!p?.guaranteed && hasFate(p.rule)
export default function DrawPlanner({ entry, account, pools, onToast }: {
  entry: AppEntry; account: string; pools: GachaPoolStat[]; onToast: (message: string) => void
}) {
  const game = String(entry.addonId)
  const rules = drawRules(game)
  const plans = entry.drawPlans?.filter(row => row.account === account && matchesDrawRule(row.plan, game)).map(row => row.plan) ?? []
  const saved = plans.at(-1)
  const [plan, change] = useState(() => saved ?? seedPlan(game, undefined, pools))
  const [checkFate, setCheckFate] = useState(() => savedFate(saved))
  const [busy, setBusy] = useState(false)
  const issue = drawPlanIssue(plan)
  const valid = !checkFate && !issue && validPlan(plan)
  const estimate = useMemo(() => valid ? prepareDrawForecast(plan) : null, [
    valid, plan.rule, plan.pity, plan.guaranteed, plan.radiance, plan.groupUp, plan.firstBonus, plan.discount,
    plan.progress, plan.square, plan.copies, plan.up, plan.hard, plan.rate, plan.soft, plan.step,
    plan.pendingUrgent, plan.discountTens, plan.sharedPity, plan.bigRun, plan.claimUnits, plan.selectorProgress, plan.randomUp
  ])
  const data = estimate?.(plan)
  const patch = (p: Partial<DrawPlan>) => {
    if (p.guaranteed !== undefined) setCheckFate(false)
    else if (p.name !== undefined && p.name !== plan.name && savedFate(plan)) setCheckFate(true)
    change(prev => {
      const next = { ...prev, ...p }
      if (next.bigRun && next.radiance < 3 * (next.bigRun + Number(next.guaranteed))) next.bigRun = 0
      return next
    })
  }
  const preset = rules.find(r => r.id === plan.rule)
  const [resource, ticket] = drawResources(game, plan.rule)
  const unit = preset?.unit ?? (preset?.bundleCost || discountCount(plan) ? '张票' : '抽')
  const ticketOnly = resource === ticket && !!preset
  const fate = hasFate(plan.rule)
  const replay = isReplay(plan.rule)
  const zzzStandard = game === 'zzz' && (plan.rule === 'stableFirst' || plan.rule === 'standard')
  const standardBoard = plan.rule === 'standardBoard'
  const urgent = urgentEarned(plan.rule, plan.progress)
  const allowGuarantee = !preset || (!preset.firstOnly && !preset.progressLimit && preset.up !== 100 && plan.rule !== 'unbound')
  const assign = (id: string) => {
    if (id === plan.rule) return
    const next = selectPlan(game,id,plan,plans,pools)
    change(next)
    setCheckFate(savedFate(next))
  }
  const save = async (reset = false) => {
    setBusy(true)
    try {
      await window.api.saveDrawPlan(entry.id, account, plan.rule, reset ? null : plan)
      if (reset) {
        change(seedPlan(preset ? game : '', preset, pools))
        setCheckFate(false)
      }
      onToast(reset ? '已恢复默认参数' : '已保存这个账号的预算')
    } catch (e) { onToast(failureText(e, '预算保存失败')) } finally { setBusy(false) }
  }
  const batches = (key: 'pity' | 'progress', label: string, limit: number) =>
    <label className="draw-number">{label}<Select ariaLabel={label} value={String(plan[key])} options={Array.from(
      {length: Math.floor(limit / 10) + 1}, (_,i) => ({value:String(i * 10),label:i + ' 次'}))}
      onChange={v => patch({[key]:Number(v)})} /></label>
  const number = (key: NumberKey, label: string, min = 0, max = 100000000, step = 1) =>
    <label className="draw-number">{label}<input type="number" className="input" min={min} max={max} step={step}
      value={Number.isFinite(plan[key] ?? 0) ? plan[key] ?? 0 : ''} onChange={e => {
        const value = e.target.valueAsNumber
        const next: Partial<DrawPlan> = { [key]: value }
        if (key === 'progress') {
          if (plan.rule === 'stableFirst') next.discountTens = undefined
          if (plan.pendingUrgent !== undefined) next.pendingUrgent = Math.min(plan.pendingUrgent, urgentEarned(plan.rule, value) || 0)
          if (plan.rule === 'double' && value <= 150) next.groupUp = false
        }
        patch(next)
      }} /></label>
  return <div className="draw-plan-layout">
    <section className="panel">
      <div className="panel-head">
        <InlineEdit ariaLabel="抽卡目标名称" className="draw-target" value={plan.name} placeholder="给抽卡目标起个名字" onCommit={value => patch({ name: value.slice(0, 40) })} />
        <button className="btn sm primary" disabled={busy || !data} onClick={() => void save()}>保存预算</button>
      </div>
      <div className="panel-body draw-form">
        <Select ariaLabel="卡池模型" value={plan.rule} onChange={assign} options={[
          ...rules.map(r => ({ value: r.id, label: r.name + (plans.some(p => p.rule === r.id) ? ' · 已存' : '') })), { value: 'manual', label: '自定义概率模型' }
        ]} />
        <div className="draw-fields">
          {!preset?.firstOnly && number('copies', '目标份数', 1, 7)}
          {plan.claimUnits ? batches('pity', '连续未出六星的申领', 30) : !preset?.bundleCost && plan.rule !== 'stableFirst' && number('pity', plan.rule === 'arc' || plan.rule === 'arsenal' ? '最高品级垫抽（件）' : '当前垫抽', 0, plan.hard - 1)}
          {isBoard(plan.rule) && number('square', '当前棋盘位置', 0, 72)}
          {plan.selectorProgress !== undefined && number('selectorProgress', '常驻累计掷骰次数', 0, 49)}
          {preset?.progressLimit && (preset.bundleCost || plan.claimUnits ?
            batches('progress', plan.claimUnits ? '本池累计申领' : '已完成十连', preset.progressLimit) :
            number('progress', plan.rule === 'arc' ? '未出 UP 件数' :
              plan.rule === 'single' ? '连续未中（最多填 150）' : plan.rule === 'double' ? '本期累计（最多填 300）' :
              plan.rule === 'arsenal' ? '本池已出件数' : plan.rule === 'stableFirst' ? '已调频次数（含单抽）' :
              plan.rule === 'rebuild' ? '同名池累计常规抽数' : plan.rule === 'permit' || plan.rule === 'joint' ? '本期常规抽数' : '本期已抽', 0, preset.progressLimit))}
          {urgent > 0 && <label className="draw-number">已获未用加急十连<Select ariaLabel="已获未用加急十连"
            value={String(plan.pendingUrgent ?? 0)} onChange={v => patch({pendingUrgent:Number(v)})}
            options={Array.from({length:urgent+1}, (_,i) => ({value:String(i),label:i + ' 次'}))} /></label>}
          {(zzzStandard || standardBoard) && plan.progress >= 0 && plan.progress < 50 && <label className="draw-number">优先使用八折十连
            <Select ariaLabel="优先使用八折十连" value={String(discountCount(plan))} onChange={v => patch({discountTens:Number(v)})}
              options={Array.from({length:discountLimit(plan.rule,plan.progress)+1}, (_,i) => ({
                value:String(i), label:i ? i + ' 次，再单抽' : '只单抽'
              }))} /></label>}
          {number('tickets', '已有' + ticket)}{!ticketOnly && number('currency', '现有' + resource)}
          {plan.rule === 'arc' && number('spareKeys', '零散三重钥匙', 0, 9)}
          {number('daily', '每日新增' + resource)}{number('days', '剩余天数', 0, 3650)}
          {number('extra', '额外' + resource)}{!preset && number('cost', '每抽消耗', 1, 1000000)}
        </div>
        {preset && !ticketOnly && <div className="hint">每{['arc','arsenal'].includes(plan.rule) ? '次' : '张票'}按 {plan.cost} {resource}折算。每日和额外收入按{resource}填写。</div>}
        {preset?.railDirect !== undefined && <>
          <Switch label="本期五星随机八选一包含 UP" checked={plan.randomUp ?? plan.up > preset.railDirect}
            onChange={randomUp => patch({randomUp})} />
          <div className="hint">小保底命中率 {featuredPercent(plan,preset)}%，已包含 {preset.railDirect}% 直出。</div>
        </>}
        {standardBoard && <Switch label="计入首次满 50 次的自选 S 级" checked={plan.selectorProgress !== undefined}
          onChange={checked => patch({selectorProgress:checked ? Math.min(49, plan.pity) : undefined})} />}
        {plan.rule === 'arsenal' && <>
          <Switch label="按整次申领累计保底" checked={!!plan.claimUnits}
            onChange={claimUnits => patch({claimUnits, pity: Math.floor(plan.pity / 10) * 10, progress: Math.floor(plan.progress / 10) * 10})} />
          <div className="hint">{plan.claimUnits ? '每次申领 10 件，同批任一件出六星后按整批重置。批内保底位置未公开，按无六星时补一件估算。' :
            '逐件近似与游戏按次公示有差别。切回按次时只保留完整的十件，请核对两项进度。'}</div>
        </>}
        {plan.rule === 'double' && plan.progress > 150 && <>
          <Switch label="期间抽过其他共享水位池" checked={!!plan.sharedPity}
            onChange={sharedPity => patch({sharedPity,groupUp:sharedPity && firstAwardUsed(plan)})} />
          {plan.sharedPity ? <Switch label="首档已发放给另一名 UP" checked={plan.groupUp}
            onChange={groupUp => patch({groupUp})} /> :
          <div className="hint">按本期只抽此池推算，{firstAwardUsed(plan) ? '第一档已给另一名 UP。' : '第一档仍待兑现。'}</div>}
        </>}
        {plan.rule === 'radiance' && <>
          <Select ariaLabel="捕获明光计数" value={String(plan.radiance)} onChange={v => patch({ radiance: Number(v) })}
            options={Array.from({ length: 10 }, (_, i) => ({ value: String(i), label: '明光计数 ' + i +
              (i === 3 ? ' · 初始' : i === 9 ? ' 及以上' : '') + '　小保底 UP ' + percent(smallPityUpChance(i)) }))} />
          <div className="hint">下次小保底直接触发明光的模型估计为 {percent(radianceChance(plan.radiance))}。
            {plan.radiance < 6 && '低计数按 0 近似。'}官方公示基础触发率 0.018%，综合 UP 概率 55%。</div>
          <div className="hint">公示预留按已确认连续 {plan.bigRun ?? 0} 次靠大保底获得 UP 计算。可在下方按出金顺序带入，未知按 0 次预留。</div>
          <RadianceHistory appId={entry.id} current={plan} apply={patch}
            pool={pools.find(p => preset?.types.includes(p.poolType ?? ''))} />
        </>}
        {weaponEvent(plan.rule) && <Switch label="上次五星是非 UP 武器" checked={plan.groupUp}
          onChange={groupUp => patch({groupUp})} />}
        {replay && <>
          <Switch label="本期首个 S 级自选福利未使用" checked={plan.firstBonus} onChange={firstBonus => patch({firstBonus})} />
          <Switch label="先用八折十连" checked={plan.discount} onChange={discount => patch({discount})} />
        </>}
        {allowGuarantee && <Switch label={fate ? '本期当前定轨已有 1 点命定值' : replay ? '持有常规大保底' : '下一次出金必为目标'}
          checked={plan.guaranteed} onChange={guaranteed => patch({ guaranteed })} />}
        {fate && plan.guaranteed && <div className="page-actions">
          {checkFate && <button className="btn sm primary" onClick={() => setCheckFate(false)}>本期定轨未变</button>}
          <button className="btn sm" onClick={() => patch({ guaranteed:false })}>换期或改选，清零命定值</button>
        </div>}
        {weaponEvent(plan.rule) && <div className="hint">公示最多 80 抽出五星，统计模型在第 {weaponTableEnd} 抽封顶。
          {data?.timingGap ? '当前垫抽已超出模型范围，下一金的条件概率未知。估计区间分别按最晚和最早出金计算。' : ''}</div>}
        {preset && <div className="draw-note">{preset.note}</div>}
        {!!preset?.types.length && <div className="hint">默认使用此账号对应卡池的已知垫抽，缺少依据时填 0。请核对最新记录。
          <button className="btn sm ghost" onClick={() => patch({ pity: seedPlan(game, preset, pools).pity })}>重新带入</button>
        </div>}
        <details open={!preset}><summary>模型参数与适用范围</summary>
          {preset ? <p className="hint">{isBoard(plan.rule) ? '按每次等概率前进 1 至 6 格计算。' :
            plan.claimUnits ? '单件六星基础概率 4%，六星中 UP 占 25%。连续 3 次未出六星时第 4 次必出，第 8 次保首把 UP。' :
            plan.rule === 'novice' ? '抽完两轮仍有可能没有五星，概率曲线保留这部分未命中的可能性。' :
            '基础概率 ' + plan.rate + '% · ' + plan.hard + ' 保底' +
            (plan.step ? ' · 从第 ' + plan.soft + ' 抽起每抽增加 ' + plan.step + ' 个百分点' : '') +
            ' · 最高品级基础命中率 ' + featuredPercent(plan,preset) + '%'}</p> : <>
          <div className="draw-fields">
            {number('rate', '基础概率 %', 0, 100, .01)}{number('up', '出金时命中率 %', 0, 100, .1)}
            {number('hard', '保底抽数', 1, 300)}{number('soft', '首次提升抽数', 1, plan.hard)}
            {number('step', '每抽提升百分点', 0, 100, .01)}
          </div>
          <p className="hint">从首次提升抽数起，每抽按固定百分点提高出金率，至保底必出。未命中时下一金必为目标。命中后重置，按同池连续抽取估计。</p></>}
        </details>
        <div className="hint">{preset ? '社区近似模型' : '请按卡池说明填写，示例参数不代表本游戏规则'}，仅供规划。
          {preset && (game === 'petitplanet' ? '参考国际服星海唤舟概率公示。' : '参考一棵平衡树 GGanalysis，2026 年 12 月。')}不计额外货币返还。</div>
        {plans.some(p => p.rule === plan.rule) && <button className="btn danger" disabled={busy} onClick={() => void save(true)}>清除已保存的预算</button>}
      </div>
    </section>
    {data ? <div className="draw-stack">
      <section className="panel draw-lead"><div className="panel-body">
        <div className="draw-kicker">预算内获得 {plan.copies} 份{plan.name ? '「' + plan.name + '」' : '目标'}的估计概率</div>
        <strong className={data.timingGap ? 'draw-range' : undefined}>{chanceRange(data.chance, data.chanceUpper)}</strong>
        {game === 'genshin' && (fate || plan.rule === 'radiance' || plan.rule === 'unbound') &&
          <p>模型估计下一金命中目标 {percent(weaponEvent(plan.rule) ? targetWeaponChance(plan.groupUp,plan.guaranteed) :
            plan.guaranteed ? 1 : plan.rule === 'radiance' ? smallPityUpChance(plan.radiance) : .5)}
          {fate && plan.guaranteed && ' · 命定值优先'}{plan.rule === 'radiance' && plan.guaranteed && ' · 大保底不改变明光计数'}</p>}
        <p>现在有 {data.available} {unit}，预计攒到 <b>{data.budget} {unit}</b>。当前达成概率 {chanceRange(data.nowChance, data.nowChanceUpper)}。</p>
        {data.pmf[0] > 0 && <p>未用的加急十连已计入。只用免费机会命中 {percent(data.pmf[0])}。</p>}
        {data.reserve === null ? <p>未定轨不保证拿到指定武器。达到 90% 概率需 {data.p90} 抽。</p> :
        <p>{data.completion < 1 ? '本池剩余机会共消耗 ' : plan.rule === 'ep' || plan.rule === 'radiance' ? '按公示保底预留 ' : '模型上限 '}{data.reserve} {unit}
          {data.missing ? '，还差 ' + (data.reserve - data.budget) + ' ' + unit + (ticketOnly ? '' : '（' + data.missing + ' ' + resource + '）') :
            data.completion < 1 ? '，没有五星保底' : '，预算已覆盖'}。</p>}
        {data.reserve !== null && data.reserve > data.max &&
          <p className="hint">统计模型在 {data.max} 抽达到 100%。{plan.rule === 'ep'
            ? '预算仍按每 80 抽保一个五星预留。' : '预留只计入公示保障，不依赖模型预测的提前明光。'}</p>}
      </div></section>
      <ProbabilityChart key={plan.rule} forecast={data} unit={unit} />
      {plan.copies > 1 && <section className="panel"><div className="panel-head"><b>预算内能拿到几份</b></div>
        <div className="panel-body draw-form">{data.byCopy.map((v, i) => <div key={i} className="draw-bar">
          <span>至少 {i + 1} 份</span><i><em style={{ width: v * 100 + '%' }} /></i><b>{chanceRange(v, data.byCopyUpper[i])}</b>
        </div>)}</div></section>}
    </div> : <section className="panel"><div className="panel-body" role="alert">{checkFate ?
      '当前方案有 1 点命定值。记录中没有当前定轨信息，请先确认仍为同一期、同一目标。' :
      issue || '请填全数字。目标为 1 至 7 份，垫抽应小于保底抽数（最多 300），概率在 0% 到 100% 之间。'}</div></section>}
  </div>
}
