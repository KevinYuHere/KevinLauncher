import { app, dialog } from 'electron'
import sdkPath from '../../../theme-sdk/KevinLauncher-Theme-SDK.zip?asset'
import { promises as fs } from 'node:fs'
import { writeFileAtomic } from '../services/atomicFile'
import {
  chooseTheme,
  developTheme,
  exportTheme,
  installThemeFile,
  serialTheme,
  snapshot,
  uninstallTheme
} from '../services/themeRegistry'
import type { ThemeChoiceEdit } from '@shared/themePack'
import { moduleWindowOwner } from '../services/windowRole'
import { AppStore,requireApp } from '../services/appStore'
import { floatingThemeView } from '../services/themeModuleView'
import { moduleDataFile, readModuleData } from '../services/themeModuleState'
import { handleIpc } from './access'
import { broadcast } from './context'

export function registerThemeIpc() {
  const notify = () => broadcast('themes:changed')
  async function mutate<T>(action: () => Promise<T>) {
    const result = await serialTheme(action)
    notify()
    return result
  }
  async function save(id: string, bytes: Uint8Array, sdk = false) {
    const suffix = sdk ? 'zip' : 'kltheme'
    const picked = await dialog.showSaveDialog({
      title: sdk ? '保存创作手册与模板' : '导出扩展包',
      defaultPath: id + '.' + suffix,
      filters: [{ name: sdk ? '创作工具包' : 'KevinLauncher 扩展包', extensions: [suffix] }]
    })
    if (picked.canceled || !picked.filePath) return false
    await writeFileAtomic(picked.filePath, Buffer.from(bytes))
    return true
  }
  handleIpc('themes:sdk', async () => save('KevinLauncher-Theme-SDK', await fs.readFile(sdkPath), true))
  handleIpc('themes:list', event => serialTheme(async () => {
    const library = await snapshot()
    const owner = moduleWindowOwner(event.sender)
    if (!owner) return library
    const params = owner.appId ? requireApp(await AppStore.load(),owner.appId).themeWorkParams : undefined
    return floatingThemeView(library,owner,await readModuleData(moduleDataFile(app.getPath('userData'))),params)
  }))
  handleIpc('themes:choose', (_e, choice: ThemeChoiceEdit) => mutate(() => chooseTheme(choice)))
  handleIpc('themes:install', async (_e, drop?: string) => {
    const path =
      drop ??
      (
        await dialog.showOpenDialog({
          title: '选择扩展包',
          properties: ['openFile'],
          filters: [{ name: 'KevinLauncher 扩展包', extensions: ['kltheme'] }]
        })
      ).filePaths[0]
    return path ? mutate(() => installThemeFile(path)) : null
  })
  handleIpc('themes:develop', async () => {
    const path = (
      await dialog.showOpenDialog({ title: '选择要实时预览的扩展包目录', properties: ['openDirectory'] })
    ).filePaths[0]
    return path ? mutate(() => developTheme(path, notify)) : null
  })
  handleIpc('themes:remove', (_e, id: string) => mutate(() => uninstallTheme(id)))
  handleIpc('themes:export', async (_e, id: string) => save(id, await exportTheme(id)))
}
