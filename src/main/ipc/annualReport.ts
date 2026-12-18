import { BrowserWindow, dialog } from 'electron'
import { extname } from 'node:path'
import { handleIpc } from './access'
import { gacha, playTime } from './context'
import { AppStore } from '../services/appStore'
import { collectAnnualReport, validateReportPng } from '../services/annualReport'
import { writeFileAtomic } from '../services/atomicFile'

export function registerAnnualReportIpc(): void {
  handleIpc('annual:read', async (_event, year: number) => collectAnnualReport(
    (await AppStore.load()).apps, () => playTime.reportSessions(), id => gacha.load(id), new Date(), year
  ))
  handleIpc('annual:save', async (event, year: number, bytes: Uint8Array) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (!parent) return false
    const png = validateReportPng(year, bytes)
    const {canceled,filePath} = await dialog.showSaveDialog(parent, {
      title:'保存年度游戏报告', defaultPath:'KevinLauncher-'+year+'-年度游戏报告.png',
      filters:[{name:'PNG 图片', extensions:['png']}]
    })
    if (canceled || !filePath) return false
    if (extname(filePath).toLowerCase() !== '.png') throw new Error('请选择 PNG 文件')
    await writeFileAtomic(filePath, png)
    return true
  })
}
