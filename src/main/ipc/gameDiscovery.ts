import { AppStore } from '../services/appStore'
import { dialog } from 'electron'
import { discoverExtensionGames, loadDiscoveryProfiles } from '../services/extensionGameService'
import type { GameDiscoveryRequest } from '@shared/gameDiscovery'
import { scanInstalledGames } from '../services/installedGameScan'
import { ADDON_IDS } from '../addons/registry'
import { currentDataGeneration, runWithDataAccess } from './dataAccess'
import { knownPicturesDirectories } from '../services/gameScreenshots'
import { log } from '../services/logger'
import { handleIpc } from './access'

/**
 * On-demand, read-only discovery. This handler never imports a game and never
 * writes config; the renderer must show the verified candidates and call the
 * existing `apps:add` command only after the user's confirmation.
 */
export function registerGameDiscoveryIpc(): void {
  const requests = new Map<string, AbortController>()
  handleIpc('gameDiscovery:chooseProfileRoot', async ({sender}) => {
    const {filePaths, canceled} = await dialog.showOpenDialog({title: '选择扩展适配的游戏安装目录', properties: ['openDirectory']})
    if (canceled || !filePaths[0] || sender.isDestroyed()) return null
    const apps = (await AppStore.load()).apps
    return {candidates: [], scannedAt: new Date().toISOString(),
      ...await discoverExtensionGames(sender, currentDataGeneration(), await loadDiscoveryProfiles(), apps, filePaths[0], [])}
  })
  handleIpc('gameDiscovery:scan', async ({sender}, options: GameDiscoveryRequest = {}) => {
    if (!options || typeof options !== 'object' ||
        (options.mode !== undefined && options.mode !== 'quick' && options.mode !== 'deep') ||
        (options.addonId !== undefined && !ADDON_IDS.includes(options.addonId)) ||
        (options.requestId !== undefined && (typeof options.requestId !== 'string' || !/^[\w-]{1,80}$/.test(options.requestId)))) {
      throw new Error('游戏扫描参数无效')
    }
    const id = options.requestId
    const key = id && `${sender.id}/${id}`
    const controller = new AbortController()
    if (key) {
      requests.get(key)?.abort()
      requests.set(key, controller)
    }
    const cancel = (): void => controller.abort()
    sender.once('destroyed', cancel)
    try {
      const {apps, profiles, generation} = await runWithDataAccess('apps:list', async () => ({
        apps:(await AppStore.load()).apps, profiles: options.addonId ? [] : await loadDiscoveryProfiles(), generation: currentDataGeneration()
      }))
      const result = await scanInstalledGames({
        mode: options.mode ?? 'quick', addonId: options.addonId, refresh: options.refresh === true, signal: controller.signal,
        existingApps: apps, picturesDirectories: knownPicturesDirectories(),
        onProgress: id ? progress => {
          if (!sender.isDestroyed() && !controller.signal.aborted) sender.send('gameDiscovery:progress', id, progress)
        } : undefined
      })
      log(`gameDiscovery (${result.mode}): ${result.candidates.length} verified candidate(s)` +
        (result.coverage ? `, ${result.coverage.issueCount} unavailable location(s)` : ''))
      if (options.addonId) return result
      const extensions = await discoverExtensionGames(sender, generation, profiles, apps, null, result.candidates, controller.signal)
      controller.signal.throwIfAborted()
      if (currentDataGeneration() !== generation) throw Error('启动器数据已更换，请重新查找')
      return {...result, extensionCandidates: extensions.extensionCandidates, warnings: [...result.warnings, ...extensions.warnings]}
    } finally {
      sender.removeListener('destroyed', cancel)
      if (key && requests.get(key) === controller) requests.delete(key)
    }
  })
  handleIpc('gameDiscovery:cancel', ({sender}, id: string) => {
    if (typeof id === 'string') requests.get(`${sender.id}/${id}`)?.abort()
  })
}
