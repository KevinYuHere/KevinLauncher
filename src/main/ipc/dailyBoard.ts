import { handleIpc } from './access'
import { dailyFacts, editCard } from '../services/dailyBoard'
import { gacha, playTime, notifyAppsChanged } from './context'

export function registerDailyBoardIpc() {
  handleIpc('daily:read', () => dailyFacts(gacha, playTime))
  handleIpc('daily:edit', async (_e, id: string, card: unknown) => {
    await editCard(id, card)
    notifyAppsChanged()
  })
}
