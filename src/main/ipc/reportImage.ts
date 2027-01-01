import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron'
import { extname } from 'node:path'
import { validateReportPng } from '../services/annualReport'
import { writeFileAtomic } from '../services/atomicFile'

export async function saveReportImage(event: IpcMainInvokeEvent, bytes: Uint8Array, title: string,
  defaultPath: string, height?: number, year = new Date().getFullYear()) {
  const parent = BrowserWindow.fromWebContents(event.sender)
  if (!parent) return false
  const png = validateReportPng(year, bytes)
  if (height && png.readUInt32BE(20) !== height) throw new Error('请重新生成图片')
  const { canceled, filePath } = await dialog.showSaveDialog(parent, {
    title: '保存' + title, defaultPath, filters: [{ name: 'PNG 图片', extensions: ['png'] }]
  })
  if (canceled || !filePath) return false
  if (extname(filePath).toLowerCase() !== '.png') throw new Error('请选择 PNG 文件')
  await writeFileAtomic(filePath, png)
  return true
}
