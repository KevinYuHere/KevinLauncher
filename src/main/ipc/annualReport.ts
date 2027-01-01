import { saveReportImage } from './reportImage'
import { handleIpc } from './access'
import { gacha, playTime } from './context'
import { AppStore } from '../services/appStore'
import { collectAnnualReport } from '../services/annualReport'

export function registerAnnualReportIpc(): void {
  handleIpc('annual:read', async (_event, year: number) => collectAnnualReport(
    await AppStore.library(), () => playTime.reportSessions(), id => gacha.load(id), new Date(), year
  ))
  handleIpc('annual:save', async (event, year: number, bytes: Uint8Array) => {
    return saveReportImage(event, bytes, '年度游戏报告', 'KevinLauncher-' + year + '-年度游戏报告.png', undefined, year)
  })
}
