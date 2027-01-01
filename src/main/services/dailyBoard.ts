import { accountLabel } from '@shared/drawAccounts'
import { validDailyCard, type DailyFacts } from '@shared/dailyBoard'
import { isGachaGameId } from '../gacha/newGames'
import type { GachaStore } from '../gacha/gachaStore'
import type { PlayTimeStore } from './playTimeStore'
import { AppStore } from './appStore'

export async function dailyFacts(history: GachaStore, playTime: PlayTimeStore): Promise<DailyFacts[]> {
  const apps = await AppStore.dailyApps()
  if (!apps.length) return []
  await playTime.load().catch(() => undefined)
  const result: DailyFacts[] = []
  for (const app of apps) {
    const row: DailyFacts = { id: app.id, lastPlay: playTime.lastPlay(app.id, Date.now()), accounts: [] }
    if (isGachaGameId(app.addonId)) {
      try {
        row.accounts = (await history.accounts(app.id, app.addonId)).map(a => ({ key: a.key, label: accountLabel(a) }))
      } catch { row.unavailable = true }
    }
    result.push(row)
  }
  return result
}

export async function editCard(id: string, value: unknown) {
  if (value && typeof value === 'object' && 'remove' in value &&
      typeof value.remove === 'string' && value.remove.startsWith('manual-')) {
    await AppStore.mutateApp(id, entry => {
      const cards = entry.dailyCards?.filter(card => card.key !== value.remove)
      if (!cards || cards.length === entry.dailyCards?.length) throw new Error('未找到这个独立账号')
      if (cards.length) entry.dailyCards = cards
      else delete entry.dailyCards
    })
    return
  }
  if (!validDailyCard(value)) throw new Error('请检查账号、任务名称和体力设置')
  await AppStore.mutateApp(id, entry => {
    const cards = (entry.dailyCards ?? []).filter(c => c.key !== value.key)
    if (cards.length >= 128) throw new Error('日常账号数量已达上限')
    cards.push(value)
    entry.dailyCards = cards
  })
}
