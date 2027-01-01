import type { GachaGame, GachaPoolStat, GachaStats, NteGachaStats } from './types'
import type { DrawPlan } from './drawPlan'

export interface DrawAccount {
  key: string
  uid: string
  server?: string
  first: string
  last: string
  synced?: number
  conflicts: number
  nte?: NteGachaStats
}
export interface SavedDrawPlan {
  account: string
  plan: DrawPlan
}
export function accountKey(game: GachaGame, uid: string, server?: string): string {
  return JSON.stringify([game, uid, server ?? null])
}
export function accountLabel(account: Pick<DrawAccount, 'uid' | 'server'>): string {
  return (account.uid ? 'UID ' + account.uid : '未记录 UID') + (account.server ? ' · 区服 ' + account.server : '')
}
export function parseAccountKey(key: unknown, game?: string): Pick<DrawAccount, 'uid' | 'server'> | null {
  if (typeof key !== 'string' || key.length > 1024) return null
  try {
    const parts: unknown = JSON.parse(key)
    if (!Array.isArray(parts) || parts.length !== 3) return null
    const [id, uid, server] = parts
    if (typeof id !== 'string' || !id || (game !== undefined && id !== game) || typeof uid !== 'string' ||
        (server !== null && typeof server !== 'string') || key !== accountKey(id as GachaGame, uid, server)) return null
    return { uid, server: server ?? undefined }
  } catch { return null }
}

/** Budgets saved before the first sync or retained after clearing history stay accessible only in the planner. */
export function accountOptions(game: string, accounts: readonly DrawAccount[], plans?: readonly SavedDrawPlan[]) {
  const options = accounts.map(a => ({ value: a.key, label: accountLabel(a) }))
  if (!plans?.length) return options
  const seen = new Set(accounts.map(a => a.key))
  for (const { account } of plans) {
    if (seen.has(account)) continue
    const owner = parseAccountKey(account, game)
    if (!owner) continue
    options.push({ value: account, label: accountLabel(owner) + ' · 仅预算' })
    seen.add(account)
  }
  return options
}

export function belongsTo(pool: GachaPoolStat, account: string): boolean {
  return accountKey(pool.game, pool.uid, pool.server) === account
}
export function accountStats(all: GachaStats, account: DrawAccount): GachaStats {
  const pools = all.pools.filter(pool => belongsTo(pool, account.key))
  const rankCounts: Record<string, number> = {}
  let total = 0
  for (const pool of pools) {
    total += pool.count
    for (const [tier, n] of Object.entries(pool.rankCounts ?? {})) rankCounts[tier] = (rankCounts[tier] ?? 0) + n
  }
  return { ...all, pools, total, rankCounts, nte: account.nte, lastUpdated: account.last || null }
}

export function checkDrawHealth(account: DrawAccount, stats: GachaStats, now = Date.now()): string[] {
  const warnings: string[] = []
  if (!account.uid) warnings.push('记录缺少 UID，无法区分这些记录的账号。')
  if (account.conflicts) warnings.push('最近导入有 ' + account.conflicts + ' 条同编号的物品或品级冲突，已保留原记录。')
  const age = account.synced ? Math.floor((now - account.synced) / 86400000) : null
  if (age !== null && age >= 30) {
    warnings.push('距上次同步已有 ' + age + ' 天。' + (age >= 150
      ? '部分接口的历史查询窗口有限，请尽快同步并备份，以免较早记录过期。' : '建议更新记录。'))
  } else if (age === null && account.uid) {
    warnings.push('没有可核实的在线同步时间，请定期导出备份。')
  }
  const unknown = stats.pools.filter(p => !p.topPityKnown && ['genshin', 'starrail', 'zzz', 'arknights'].includes(p.game))
  if (unknown.length) warnings.push(unknown.length + ' 个卡池的顺序或品级信息不足，保底进度不确定。')
  return warnings
}
