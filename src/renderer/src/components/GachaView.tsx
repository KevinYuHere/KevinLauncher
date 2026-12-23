import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { AddonDescriptor, AppEntry, GachaPoolStat, GachaRecordPage, GachaStats } from '@shared/types'
import { errorReason, failureText, rankClass } from '../format'
import { confirm } from './confirm'
import NewGameHistoryActions from './NewGameHistoryActions'
import NteHistoryNotes from './NteHistoryNotes'
import PetitHistoryEntry from './PetitHistoryEntry'
import Select from './Select'
import Icon from './Icon'
import Switch from './Switch'
import InlineEdit from './InlineEdit'

// Gacha history for the current app: a per-banner breakdown, rarity counts and
// the raw record list. The three original games can fetch from their service;
// Endfield uses its official in-game history link and NTE uses screenshots that
// are recognised and reviewed locally. Both new-game paths are mounted through
// their own component and write nothing before the player asks them to.
interface GachaViewProps {
  entry: AppEntry
  addon: AddonDescriptor | undefined
  onBack: () => void
  onToast: (message: string) => void
  /** True while any app's gacha records are being fetched. */
  updating: boolean
}

interface NewGameView {
  id: 'petitplanet' | 'endfield' | 'nte'
  name: string
  sourceHint: string
  emptyHint: string
  importHint: string
  poolLabels: Record<string, string>
  template: string
}

const MANUAL_TEMPLATE = (game: 'petitplanet' | 'endfield' | 'nte', category: string) => JSON.stringify({
  format: 'kevinlauncher-gacha-manual',
  version: 1,
  game,
  uid: '',
  records: [{
    time: '2026-12-04 12:00:00',
    pool: game === 'petitplanet' ? '星海唤舟' : '卡池名称',
    name: '记录名称',
    uid: '',
    rarity: null,
    category
  }]
}, null, 2)

const NEW_GAME_VIEWS: Record<string, NewGameView> = {
  petitplanet: {
    id: 'petitplanet',
    name: '星布谷地',
    sourceHint: '「星海唤舟」、服饰、奇物和家具等记录按游戏内可见信息手动填写；启动器不读取帐号或凭证，暂未核实官方个人记录读取方式。',
    emptyHint: '在上方按游戏内可见信息逐条填写物品、祈愿/活动名称和当地时间，核对预览后才会保存；不会计算或推测保底。',
    importHint: '导入失败。请选择星布谷地本机记录 JSON；缺少 UID、稀有度等字段会保留为空，不会自动猜测。',
    poolLabels: { manual: '未分类' },
    template: MANUAL_TEMPLATE('petitplanet', '服饰')
  },
  endfield: {
    id: 'endfield',
    name: '明日方舟：终末地',
    sourceHint: '在游戏内打开「寻访记录」并复制官方链接，填写当前角色 ID 与区服 ID 后可同步干员寻访和武库申领；也可另行导入你自行导出的记录文件。',
    emptyHint: '点上方「正常同步」：先在游戏内打开「寻访记录」复制官方链接，并填写当前角色 ID 与区服 ID。首次同步会完整读取，更新时会使用可信检查点。',
    importHint: '导入失败。请选择属于终末地的记录文件（endgacha.kwer.top 校验／纯寻访 JSON 或 EndfieldGachaHelper JSON）。',
    poolLabels: { character: '角色寻访', weapon: '武库申领' },
    template: MANUAL_TEMPLATE('endfield', 'character')
  },
  nte: {
    id: 'nte',
    name: '异环',
    sourceHint: '选择《异环》游戏内历史页截图后，由 Windows 在本机离线 OCR 识别，再在核对表中确认；也可另行导入 nte-gacha-export 2.1 JSON。',
    emptyHint: '点上方「选择历史截图并识别」，选择一张或多张带页码的《异环》游戏内历史页 JPG/PNG 截图。识别只在本机进行，确认表格后才会写入。',
    importHint: '导入失败。请选择 nte-gacha-export 2.1 JSON；文件格式和字段会逐条校验。',
    poolLabels: { monopoly: '棋盘研募', fork: '弧盘研募' },
    template: MANUAL_TEMPLATE('nte', 'monopoly')
  }
}

interface ManualPreviewRow {
  key: string
  time: string
  pool: string
  name: string
  uid: string
  rarity: string
  category: string
}

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

/** Renderer-only basic preview; the main-process import performs final validation. */
function previewManual(raw: string, game: NewGameView): { rows: ManualPreviewRow[]; error: string } {
  let document: unknown
  try {
    document = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return { rows: [], error: '不是有效的 JSON。' }
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    return { rows: [], error: '根对象必须是 JSON 对象。' }
  }
  const file = document as Record<string, unknown>
  if (file.format !== 'kevinlauncher-gacha-manual' || file.version !== 1) {
    return { rows: [], error: 'format 必须是 kevinlauncher-gacha-manual，version 必须是 1。' }
  }
  if (file.game !== game.id) return { rows: [], error: `文件声明的游戏不是${game.name}。` }
  if (!Array.isArray(file.records)) return { rows: [], error: 'records 必须是数组。' }
  if (file.records.length > 5000) return { rows: [], error: '手动记录超过 5000 条，请拆分为多个文件。' }
  const defaultUid = typeof file.uid === 'string' ? file.uid : ''
  const rows: ManualPreviewRow[] = []
  for (let index = 0; index < file.records.length; index++) {
    const rawRow = file.records[index]
    if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
      return { rows: [], error: `第 ${index + 1} 条记录必须是对象。` }
    }
    const row = rawRow as Record<string, unknown>
    const time = typeof row.time === 'string' ? row.time.trim() : ''
    if (!WALL_CLOCK.test(time)) return { rows: [], error: `第 ${index + 1} 条记录的时间必须是 YYYY-MM-DD HH:MM:SS。` }
    const pool = typeof row.pool === 'string' ? row.pool.trim()
      : typeof row.bannerName === 'string' ? row.bannerName.trim() : ''
    if (!pool) return { rows: [], error: `第 ${index + 1} 条记录缺少卡池名称。` }
    const name = typeof row.name === 'string' ? row.name.trim()
      : typeof row.itemName === 'string' ? row.itemName.trim() : ''
    if (!name) return { rows: [], error: `第 ${index + 1} 条记录缺少物品名称。` }
    const category = typeof row.category === 'string' ? row.category.trim() : ''
    if (game.id === 'endfield' && category !== 'character' && category !== 'weapon') {
      return { rows: [], error: `第 ${index + 1} 条记录 category 必须是 character 或 weapon。` }
    }
    if (game.id === 'nte' && category !== 'monopoly' && category !== 'fork') {
      return { rows: [], error: `第 ${index + 1} 条记录 category 必须是 monopoly 或 fork。` }
    }
    const rarity = row.rarity === undefined || row.rarity === null ? '未记录' : String(row.rarity)
    rows.push({
      key: `${index}:${time}:${pool}:${name}`,
      time,
      pool,
      name,
      uid: typeof row.uid === 'string' ? row.uid : defaultUid,
      rarity,
      category: category || (game.id === 'petitplanet' ? '手动' : '')
    })
  }
  return { rows, error: '' }
}

function newGameView(addonId: string): NewGameView | null {
  return Object.hasOwn(NEW_GAME_VIEWS, addonId) ? NEW_GAME_VIEWS[addonId] : null
}

/** Rarity text that never invents a scale for a game without one. */
function rankText(addonId: string, rank: number): string {
  if (addonId === 'arknights') return `${rank + 1}★`
  if (addonId === 'zzz') return rank >= 4 ? 'S' : rank === 3 ? 'A' : 'B'
  if (newGameView(addonId)) return rank > 0 ? `${rank}★` : '—'
  return rank > 0 ? `${rank}★` : '—'
}

/** Endfield weapon counters are per claim (a claim contains ten items). */
function unitText(pool: GachaPoolStat): string {
  return pool.unit === 'claim' ? '次申领' : '抽'
}

function poolCountText(pool: GachaPoolStat): string {
  if (pool.unit === 'claim') {
    return `${pool.claimCount ?? 0} 次完整申领 · ${pool.itemCount ?? pool.count} 件`
  }
  if (pool.game === 'nte') {
    // NTE pool counts exclude retained explicit gift rows and never claim a
    // 研募 draw count: a monopoly row is one die roll, a fork row is one item.
    return pool.poolType === 'fork'
      ? `${pool.count} 行弧盘奖励`
      : `${pool.count} 次掷骰`
  }
  return `${pool.count} 抽`
}

function pityLine(pool: GachaPoolStat, tier: 'top' | 'second'): { text: string; title: string } {
  const second = tier === 'second'
  const known = second ? pool.secondPityKnown : pool.topPityKnown
  const basis = second ? pool.secondPityBasis : pool.topPityBasis
  const value = second ? (pool.secondPity ?? 0) : pool.topPity
  const max = second ? pool.secondPityMax : pool.topPityMax
  const unit = unitText(pool)
  const rule = pool.pityRule
  const title = [
    rule,
    known
      ? '按官方规则与可证明的连续同步范围计算。'
      : basis === 'observed'
        ? '仅统计已记录范围，未证明更早区间连续；这是观测值，不是官方当前保底。'
        : '缺少可证明的卡池类型、连续来源范围或免费/稀有度标记，未计算官方保底。'
  ].filter(Boolean).join('\n')
  if (!max) {
    return { text: '未核实卡池类型，不计算保底', title }
  }
  if (known) {
    return { text: `已 ${value} ${unit}未出 · ${max} ${unit}内必出`, title }
  }
  if (basis === 'observed') {
    return { text: `已记录 ${value} ${unit}未出（观测）`, title }
  }
  return { text: '记录不足，无法确认官方保底', title }
}

export default function GachaView({
  entry,
  onBack,
  onToast,
  updating
}: GachaViewProps): ReactElement {
  const addonId = entry.addonId ? String(entry.addonId) : ''
  const newGame = newGameView(addonId)
  const isArknights = addonId === 'arknights'
  const isMiHoYo = !newGame && !isArknights
  const [newGameBusy, setNewGameBusy] = useState(false)
  const locked = (): boolean => busy || updating || newGameBusy
  const [stats, setStats] = useState<GachaStats | null>(null)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  // A scanned link is held here instead of the editor so the auth parameter is
  // never rendered. Manual links keep working through the normal editor.
  const [capturedUrl, setCapturedUrl] = useState('')
  const [captureStatus, setCaptureStatus] = useState('')
  const [manualText, setManualText] = useState('')
  const [manualRows, setManualRows] = useState<ManualPreviewRow[] | null>(null)
  const [manualError, setManualError] = useState('')
  const [busy, setBusy] = useState(false)
  // Per-page filter; it never removes records from storage or from the "all"
  // view. An empty string means every rarity.
  const [rankFilter, setRankFilter] = useState<number | null>(null)
  // Per-app (persisted): whether the second-highest rarity is shown.
  const showSecond = entry.gachaShowSecond ?? true

  useEffect(() => {
    setRankFilter(null)
  }, [entry.id, addonId])

  useEffect(() => {
    if (!newGame) return
    setManualText(newGame.template)
    setManualRows(null)
    setManualError('')
  }, [newGame])

  useEffect(() => {
    return window.api.onGachaChanged((appId) => {
      if (appId === null || appId === entry.id) setRevision((value) => value + 1)
    })
  }, [entry.id])

  useEffect(() => {
    let active = true
    void window.api.gachaStats(entry.id).then((next) => {
      if (!active) return
      setStats(next)
      setError('')
    }).catch((failure: unknown) => {
      if (active) {
        setError(failureText(failure, '读取抽卡记录失败。请稍后重试。若仍失败，请到设置中检查游戏模块绑定。'))
      }
    })
    return () => { active = false }
  }, [entry.id, entry.addonId, revision])

  const performUpdate = useCallback(
    async (source: string, mode: 'incremental' | 'full'): Promise<void> => {
      try {
        const result = await window.api.gachaUpdateMiHoYo(entry.id, source.trim(), mode)
        onToast(result.message ?? `更新完成：新增 ${result.added} 条，共 ${result.total} 条`)
      } catch (error) {
        const reason = errorReason(error)
        if (reason.startsWith('抽卡接口请求过快')) {
          onToast(reason)
          return
        }
        onToast(failureText(
          error,
          mode === 'full'
            ? '重新获取全部记录失败。请确认已在游戏内打开过「抽卡记录」，并检查网络后重试。'
            : '更新抽卡记录失败。请确认已在游戏内打开过「抽卡记录」，并检查网络后重试。'
        ))
      }
    },
    [entry.id, onToast]
  )

  const updateMiHoYo = useCallback(
    async (mode: 'incremental' | 'full' = 'incremental'): Promise<void> => {
      const source = (url.trim() || capturedUrl).trim()
      if (!source) {
        onToast('请先粘贴抽卡记录链接，或点「自动获取并更新」。')
        return
      }
      setBusy(true)
      try {
        await performUpdate(source, mode)
      } finally {
        setBusy(false)
      }
    },
    [capturedUrl, onToast, performUpdate, url]
  )

  const scanAndUpdate = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      const scanned = await window.api.gachaScanUrl(entry.id)
      if (!scanned) {
        onToast('没有找到抽卡链接。请先在游戏内打开「抽卡记录」页面，再回来点「自动获取并更新」。也可以直接粘贴链接。')
        return
      }
      setUrl('')
      setCapturedUrl(scanned)
      setCaptureStatus('已从游戏缓存读取抽卡链接。登录信息只保留在本页，不会显示或写入日志。')
      await performUpdate(scanned, 'incremental')
    } catch (error) {
      onToast(failureText(
        error,
        '读取游戏缓存失败。请确认游戏已登录并打开过「抽卡记录」，也可以直接粘贴链接后重试。'
      ))
    } finally {
      setBusy(false)
    }
  }, [entry.id, onToast, performUpdate])

  const loginArknights = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.api.gachaLoginArknights(entry.id)
      onToast(result.message ?? `更新完成：新增 ${result.added} 条，共 ${result.total} 条`)
    } catch (error) {
      onToast(failureText(error, '获取抽卡记录失败。请完成鹰角账号登录，并检查网络后重试。'))
    } finally {
      setBusy(false)
    }
  }, [entry.id, onToast])

  const doExport = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.gachaExport(entry.id)
      if (result) {
        onToast(result.format === 'uigf'
          ? `已导出为 UIGF v4.2 文件：${result.path}`
          : `已导出 KevinLauncher 本机备份（非 UIGF）：${result.path}`)
      }
    } catch (error) {
      onToast(failureText(error, '导出失败。请确认保存位置可写，或换一个位置后重试。'))
    }
  }, [entry.id, onToast])

  const doImport = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      const added = await window.api.gachaImport(entry.id)
      if (added !== null) {
        onToast(newGame
          ? `导入完成：新增 ${added} 条；重复记录已跳过`
          : `导入完成：新增 ${added} 条`)
      }
    } catch (error) {
      onToast(failureText(
        error,
        newGame?.importHint ?? '导入失败。请选择有效的 UIGF 或 KevinLauncher 备份文件，并确认它属于当前游戏。'
      ))
    } finally {
      setBusy(false)
    }
  }, [entry.id, newGame, onToast])

  const doClear = useCallback(async (): Promise<void> => {
    if (!(await confirm('将删除该应用的全部抽卡记录，此操作无法撤销。确定清空吗？'))) return
    try {
      await window.api.gachaClear(entry.id)
      onToast('抽卡记录已清空')
    } catch (error) {
      onToast(failureText(error, '清空失败。若有记录正在获取，请等待完成后再试。'))
    }
  }, [entry.id, onToast])

  const copyTemplate = useCallback(async (): Promise<void> => {
    if (!newGame) return
    try {
      await navigator.clipboard.writeText(manualText)
      onToast('手动记录内容已复制。请保存为 .json 文件后点「导入记录文件」。')
    } catch {
      onToast('无法写入剪贴板，请手动选择文本框内容复制。')
    }
  }, [manualText, newGame, onToast])

  const checkManual = useCallback((): void => {
    if (!newGame) return
    const result = previewManual(manualText, newGame)
    setManualError(result.error)
    setManualRows(result.error ? null : result.rows)
  }, [manualText, newGame])

  const resetManual = useCallback((): void => {
    if (!newGame) return
    setManualText(newGame.template)
    setManualRows(null)
    setManualError('')
  }, [newGame])

  const topRank = stats?.topRank ?? 0
  const secondRank = stats?.secondRank ?? null
  const pityHint = isArknights
    ? '记录不足，补全更早的寻访记录后计算'
    : '记录不足，更新或导入更早记录后计算'
  const pityHintTitle = isArknights
    ? '请重新登录鹰角账号获取完整寻访记录，或导入包含更早记录的备份'
    : '请先在游戏内打开「抽卡记录」再点更新，或导入包含更早记录的备份'

  const rankOptions = useMemo(() => {
    const ranks = new Set<number>()
    if (newGame) {
      for (const pool of stats?.pools ?? []) {
        for (const rank of Object.keys(pool.rankCounts ?? {})) ranks.add(Number(rank))
      }
    } else {
      if (topRank > 0) ranks.add(topRank)
      if (secondRank != null) ranks.add(secondRank)
    }
    return [...ranks]
      .filter((rank) => Number.isSafeInteger(rank) && rank >= 0)
      .sort((left, right) => right - left)
      .map((rank) => ({ value: String(rank), label: rank === 0 ? '未记录' : rankText(addonId, rank) }))
  }, [addonId, newGame, secondRank, stats, topRank])
  const visiblePools = (stats?.pools ?? []).filter((pool) =>
    rankFilter === null || (pool.rankCounts?.[String(rankFilter)] ?? 0) > 0
  )
  const nteGiftRows = addonId === 'nte' ? (stats?.nte?.giftRows ?? 0) : 0
  const nteUnclassifiedRows = addonId === 'nte' ? (stats?.nte?.unclassifiedRows ?? 0) : 0
  const nteRetainedOnly = addonId === 'nte' && stats !== null && stats.total === 0 &&
    (nteGiftRows > 0 || nteUnclassifiedRows > 0)
  const nteKept = [
    nteGiftRows > 0 ? `${nteGiftRows} 条赠礼` : '',
    nteUnclassifiedRows > 0 ? `${nteUnclassifiedRows} 条未分类旧记录` : ''
  ].filter(Boolean).join('、')
  const summaryText = error || (stats
    ? addonId === 'nte'
      ? stats.total > 0 || nteKept !== ''
        ? `共 ${stats.total} 条有效记录${nteKept ? `（另有 ${nteKept}保留，不计入）` : ''}`
        : '尚未获取记录'
      : stats.total > 0 ? `共 ${stats.total} 条记录` : '尚未获取记录'
    : '正在读取记录…')

  return (
    <div className="page gacha-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">{entry.name} · 抽卡记录</h1>
          <p className="page-subtitle" role={error ? 'alert' : undefined}>
            {summaryText}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn ghost" onClick={onBack}>
            返回主页
          </button>
        </div>
      </div>

      <div className="page-body">
        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              {addonId === 'petitplanet'
                ? '手动录入星布谷地记录'
                : addonId === 'endfield'
                  ? '获取官方寻访记录'
                  : addonId === 'nte'
                    ? '导入游戏内历史截图'
                    : newGame
                      ? '导入抽卡记录'
                      : '获取抽卡记录'}
            </div>
          </div>
          <div className="panel-body" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {isArknights ? (
              <button className="btn primary" disabled={locked()} onClick={() => void loginArknights()}>
                {busy ? '获取中…' : '登录鹰角账号并获取抽卡记录'}
              </button>
            ) : addonId === 'petitplanet' ? (
              <PetitHistoryEntry
                entry={entry}
                disabled={busy || updating || newGameBusy}
                onBusyChange={setNewGameBusy}
                onToast={onToast}
              />
            ) : addonId === 'endfield' || addonId === 'nte' ? (
              <NewGameHistoryActions
                entry={entry}
                disabled={busy || updating || newGameBusy}
                onBusyChange={setNewGameBusy}
                onToast={onToast}
              />
            ) : newGame ? (
              <div style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="hint">{newGame.sourceHint}</span>
                <span className="hint">
                  本页不接管帐号、不读取登录凭证，也不会把导入文件称为官方在线同步。
                </span>
                <details className="gacha-format" style={{ marginTop: 2 }}>
                  <summary style={{ cursor: 'pointer' }}>手动记录格式与模板（无结构化文件时使用）</summary>
                  <p className="hint" style={{ margin: '6px 0' }}>
                    可直接粘贴或编辑数据，先点「核对预览」检查表格，再复制内容保存为 .json 文件并导入。
                    时间须为 YYYY-MM-DD HH:MM:SS；uid、星级可留空，本机会保留为空。
                  </p>
                  <textarea
                    value={manualText}
                    onChange={(event) => {
                      setManualText(event.target.value)
                      setManualRows(null)
                      setManualError('')
                    }}
                    rows={12}
                    spellCheck={false}
                    style={{
                      width: '100%', boxSizing: 'border-box', resize: 'vertical',
                      fontFamily: 'monospace', fontSize: 12, lineHeight: 1.5
                    }}
                  />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
                    <button className="btn sm" type="button" onClick={checkManual}>
                      核对预览
                    </button>
                    <button className="btn sm ghost" type="button" onClick={resetManual}>
                      还原模板
                    </button>
                    <button className="btn sm ghost" type="button" onClick={() => void copyTemplate()}>
                      复制内容
                    </button>
                  </div>
                  {manualError && <span className="hint" role="alert">{manualError}</span>}
                  {manualRows && (
                    <div style={{ margin: '6px 0' }}>
                      <div className="hint">
                        {manualRows.length
                          ? `预览 ${manualRows.length} 条；本表只检查基本字段，保存为 .json 后主进程仍会逐条校验并去重。`
                          : 'JSON 结构有效，但没有记录。'}
                      </div>
                      {manualRows.length > 0 && (
                        <div className="pool-records" style={{ maxHeight: 240, overflow: 'auto' }}>
                          {manualRows.map((row, index) => (
                            <div className="pool-row" key={row.key}>
                              <span className="pool-row-pity">{index + 1}</span>
                              <span className="pool-row-name">{row.time} · {row.pool} · {row.name}</span>
                              <span className="pool-row-pity">
                                {row.uid ? `UID ${row.uid}` : '未记录 UID'} · {row.rarity}
                                {row.category ? ` · ${row.category}` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </details>
              </div>
            ) : isMiHoYo ? (
              <>
                <div className="gacha-url">
                  <InlineEdit
                    value={url}
                    placeholder="粘贴抽卡记录链接，或点「自动获取并更新」"
                    onCommit={(value) => {
                      setUrl(value)
                      setCapturedUrl('')
                      setCaptureStatus('')
                    }}
                  />
                  {captureStatus && (
                    <span className="hint" title="读取到的链接只在当前页面使用，离开后需要重新获取">
                      {captureStatus}
                    </span>
                  )}
                </div>
                <button className="btn" disabled={locked()} onClick={() => void scanAndUpdate()}>
                  自动获取并更新
                </button>
                <button className="btn primary" disabled={locked()} onClick={() => void updateMiHoYo()}>
                  {busy ? '更新中…' : '更新记录'}
                </button>
                <button
                  className="btn ghost"
                  disabled={locked()}
                  title="从最早记录开始重新获取全部历史。耗时较长，日常更新用「更新记录」即可"
                  onClick={() => void updateMiHoYo('full')}
                >
                  重新获取全部记录
                </button>
              </>
            ) : null}
            <button
              className="btn"
              disabled={locked()}
              title={newGame
                ? addonId === 'endfield'
                  ? '可选：从你自行导出的终末地记录文件导入，不需要游戏登录或授权链接'
                  : addonId === 'nte'
                    ? '可选：从你自行选择的异环记录文件导入；截图历史请使用上方入口'
                    : addonId === 'petitplanet'
                      ? '可选：导入你已有的星布谷地记录 JSON；日常录入请使用上方手动表单'
                      : `从玩家自行选择的 ${newGame.name} 记录文件导入`
                : '从 UIGF 或 KevinLauncher 备份文件导入记录'}
              onClick={() => void doImport()}
            >
              {addonId === 'endfield' || addonId === 'nte'
                ? '导入导出文件（可选）'
                : addonId === 'petitplanet'
                  ? '导入已有 JSON（可选）'
                  : '导入记录文件'}
            </button>
            <button
              className="btn"
              disabled={locked()}
              title="导出为 UIGF 或 KevinLauncher 本机备份文件"
              onClick={() => void doExport()}
            >
              导出记录
            </button>
            <button className="btn ghost" disabled={locked()} title="删除本应用的全部抽卡记录，无法撤销" onClick={() => void doClear()}>
              清空记录
            </button>
          </div>
        </div>

        {stats && stats.total > 0 && (
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-value">{stats.total}</div>
              <div className="stat-label">{addonId === 'nte' ? '有效记录行' : '总记录数'}</div>
            </div>
            {topRank > 0 && (
              <div className="stat-card">
                <div className={`stat-value ${rankClass(topRank, topRank)}`}>
                  {stats.rankCounts[String(topRank)] ?? 0}
                </div>
                <div className="stat-label">
                  {addonId === 'nte' ? '5★ 物品行' : `最高 ${rankText(addonId, topRank)}`}
                </div>
              </div>
            )}
            {secondRank != null && (
              <div className="stat-card">
                <div className={`stat-value ${rankClass(secondRank, topRank)}`}>
                  {stats.rankCounts[String(secondRank)] ?? 0}
                </div>
                <div className="stat-label">次高 {rankText(addonId, secondRank)}</div>
              </div>
            )}
            {newGame && (
              <div className="stat-card">
                <div className="stat-value">{stats.pools.length}</div>
                <div className="stat-label">独立卡池</div>
              </div>
            )}
            {newGame && (stats.rankCounts['0'] ?? 0) > 0 && (
              <div className="stat-card">
                <div className="stat-value">{stats.rankCounts['0']}</div>
                <div className="stat-label">未记录星级</div>
              </div>
            )}
            {newGame && (
              <div className="stat-card">
                <div className="stat-value" style={{ fontSize: 16 }}>{stats.lastUpdated ?? '—'}</div>
                <div className="stat-label">最近记录</div>
              </div>
            )}
          </div>
        )}

        {addonId === 'nte' && stats && (stats.total > 0 || nteGiftRows > 0 || nteUnclassifiedRows > 0) && (
          <NteHistoryNotes stats={stats} />
        )}

        <div className="pools-bar">
          <div className="panel-title">{newGame ? '各卡池（按来源记录分开）' : '各卡池（保底分别计算）'}</div>
          <div className="pool-controls">
            {newGame ? (
              <span className="hint">
                {addonId === 'endfield'
                  ? '官方规则只在来源可证明时计算；其余显示「已记录」观测值。120 次指定 UP 与武库第 8 次 UP 不推断。'
                  : addonId === 'nte'
                    ? '棋盘掷骰已排除明确集点赠礼；弧盘按单件行统计；无官方保底依据，进度未知。'
                    : '未内置保底或跨池共享规则'}
              </span>
            ) : (
              <Switch
                checked={showSecond}
                label="在卡池中显示次高品级"
                title="开启后在各卡池显示次高品级的保底进度与记录。顶部统计不受影响"
                onChange={(value) => void window.api.setGachaShowSecond(entry.id, value)}
              />
            )}
            {rankOptions.length > 0 && (
              <div className="gacha-rank-filter">
                <Select
                  ariaLabel="筛选记录稀有度"
                  value={rankFilter === null ? '' : String(rankFilter)}
                  options={[{ value: '', label: '全部稀有度' }, ...rankOptions]}
                  onChange={(value) => setRankFilter(value === '' ? null : Number(value))}
                />
              </div>
            )}
          </div>
        </div>

        {stats && visiblePools.length === 0 ? (
          <div className="panel">
            <div className="empty">
              <div className="empty-icon" aria-hidden="true"><Icon name="gacha" size={28} /></div>
              <div className="empty-title">
                {stats.pools.length === 0
                  ? nteRetainedOnly ? '没有可统计的有效记录' : '暂无抽卡记录'
                  : '没有符合筛选条件的记录'}
              </div>
              <div>
                {stats.pools.length === 0
                  ? nteRetainedOnly
                    ? '旧记录仍保留在本机存储和导出备份中；上方统计口径列出了未计入的赠礼或旧类型行。'
                    : newGame
                      ? newGame.emptyHint
                      : isArknights
                        ? '点击上方「登录鹰角账号并获取抽卡记录」开始获取'
                        : '先在游戏内打开一次「抽卡记录」，再点「更新记录」或「自动获取并更新」'
                  : '切换到「全部稀有度」可继续浏览这个卡池的全部记录。'}
              </div>
            </div>
          </div>
        ) : (
          <div className="pools">
            {visiblePools.map((pool) => {
              const category = pool.poolType ? (newGame?.poolLabels[pool.poolType] ?? pool.poolType) : ''
              return (
                <div className="pool-col" key={pool.group}>
                  <div className="pool-col-head">
                    <div className="pool-col-name">{pool.bannerName}</div>
                    <div className="pool-col-count">
                      {category ? `${category} · ` : ''}
                      {pool.uid ? `UID ${pool.uid}` : '未记录 UID'} · {poolCountText(pool)}
                    </div>
                  </div>

                  {newGame ? (
                    addonId === 'endfield' && pool.pityRule ? (
                      <div className="pool-pity">
                        <div className="pool-pity-line">
                          <span className="pp-tier">最高 {rankText(addonId, pool.topRank)}</span>
                          <span className="pp-val" title={pityLine(pool, 'top').title}>
                            {pityLine(pool, 'top').text}
                          </span>
                        </div>
                        {pool.secondRank != null && (
                          <div className="pool-pity-line">
                            <span className="pp-tier">次高 {rankText(addonId, pool.secondRank)}</span>
                            <span className="pp-val" title={pityLine(pool, 'second').title}>
                              {pityLine(pool, 'second').text}
                            </span>
                          </div>
                        )}
                        {pool.pityShared && (
                          <div className="pool-pity-line">
                            <span className="pp-tier">范围</span>
                            <span className="pp-val">与其他同类型池共享计数</span>
                          </div>
                        )}
                        <div className="hint" style={{ fontSize: 11, lineHeight: 1.45 }}>
                          {pool.pityRule}
                        </div>
                      </div>
                    ) : (
                      <div className="pool-pity">
                        <div className="pool-pity-line">
                          <span className="pp-tier">{category || '记录'}</span>
                          <span className="pp-val">
                            {addonId === 'endfield'
                              ? '未核实卡池类型，不计算官方保底'
                              : addonId === 'nte'
                                ? '无官方保底依据，进度未知'
                                : '独立计数，本页不计算保底'}
                          </span>
                        </div>
                      </div>
                    )
                  ) : (
                    <div className="pool-pity">
                      <div className="pool-pity-line">
                        <span className="pp-tier">最高 {rankText(addonId, pool.topRank)}</span>
                        <span className="pp-val" title={pool.topPityKnown ? undefined : pityHintTitle}>
                          {pool.topPityKnown ? `已 ${pool.topPity} 抽未出` : pityHint}
                        </span>
                      </div>
                      {showSecond && pool.secondRank != null && (
                        <div className="pool-pity-line">
                          <span className="pp-tier">
                            次高 {rankText(addonId, pool.secondRank)}
                          </span>
                          <span className="pp-val" title={pool.secondPityKnown ? undefined : pityHintTitle}>
                            {pool.secondPityKnown ? `已 ${pool.secondPity ?? 0} 抽未出` : pityHint}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <PoolRecords
                    key={`${showSecond}:${rankFilter ?? 'all'}`}
                    appId={entry.id}
                    game={addonId}
                    newGame={newGame}
                    pool={pool}
                    showSecond={newGame ? false : (rankFilter !== null || showSecond)}
                    rank={rankFilter}
                    revision={revision}
                  />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function PoolRecords({
  appId, game, newGame, pool, showSecond, rank, revision
}: {
  appId: string
  game: string
  newGame: NewGameView | null
  pool: GachaPoolStat
  showSecond: boolean
  rank: number | null
  revision: number
}): ReactElement {
  const [page, setPage] = useState<GachaRecordPage | null>(null)
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.api.gachaPage(appId, pool.group, showSecond, offset, rank ?? undefined).then((next) => {
      if (!active) return
      if (next.offset > 0 && next.offset >= next.matched) {
        setOffset(Math.max(0, Math.floor((next.matched - 1) / next.limit) * next.limit))
        return
      }
      setPage(next)
      setError('')
    }).catch((failure: unknown) => {
      if (active) {
        setError(failureText(failure, '读取该卡池记录失败。请返回主页后重新进入抽卡记录页。'))
      }
    })
    return () => { active = false }
  }, [appId, showSecond, offset, rank, revision, pool.group])

  return (
    <div className="pool-records">
      {error && <div className="pool-empty" role="alert">{error}</div>}
      {page?.records.map((record) => (
        <div className="pool-row" key={record.id}>
          <span className={`rank ${record.rankType > 0 ? rankClass(record.rankType, pool.topRank) : ''}`}>
            {rankText(game, record.rankType)}
          </span>
          <span className="pool-row-name">{record.itemName || record.itemId}</span>
          <span className="pool-row-pity">
            {newGame && !(game === 'endfield' && pool.pityRule)
              ? `${record.time}${record.count && record.count > 1 ? ` ×${record.count}` : ''}`
              : newGame && game === 'endfield' && pool.pityRule
                ? (
                    <>
                      {record.time}
                      {record.pityAtPull !== undefined && (
                        <span
                          title={record.pityBasis === 'official'
                            ? '官方规则下，与上一次同品级出货之间的证据支持间隔'
                            : '只按已记录范围计算的观测间隔，不是官方保底'}
                        >
                          {' · '}
                          {record.pityBasis === 'observed' ? '已记录 ' : ''}
                          {record.pityAtPull} {unitText(pool)}
                        </span>
                      )}
                    </>
                  )
                : (record.pityAtPull ?? '—')}
          </span>
        </div>
      ))}
      {page?.matched === 0 && <div className="pool-empty">没有符合当前品级的记录</div>}
      {page && page.matched > page.limit && (
        <div className="pool-col-head">
          <button className="btn sm ghost" disabled={page.offset === 0 || offset !== page.offset} onClick={() => setOffset(page.offset - page.limit)}>
            上一页
          </button>
          <span className="pool-col-count">{page.offset + 1}–{page.offset + page.records.length} / {page.matched}</span>
          <button className="btn sm ghost" disabled={page.offset + page.limit >= page.matched || offset !== page.offset} onClick={() => setOffset(page.offset + page.limit)}>
            下一页
          </button>
        </div>
      )}
    </div>
  )
}
