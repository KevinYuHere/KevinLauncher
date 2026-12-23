import { app, dialog, type WebContents } from 'electron'
import { dirname } from 'node:path'
import type { AppEntry } from '@shared/types'
import type { GameDiscoveryCandidate, GameDiscoveryResult } from '@shared/gameDiscovery'
import { normalizeGamePath } from '@shared/gameDiscovery'
import { activeGameProfiles, ExtensionGameReview, type GameRootPolicy } from './extensionGameDiscovery'
import { readGameInstallLocations } from './gameRegistry'

const review = new ExtensionGameReview()
export function gameRootPolicy(): GameRootPolicy {
  return {
    protectedTrees: [process.env.SystemRoot, app.getPath('userData'), dirname(process.execPath)],
    protectedRoots: [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData,
      process.env.APPDATA, process.env.LOCALAPPDATA, app.getPath('home'), app.getPath('documents'),
      app.getPath('pictures'), app.getPath('desktop'), app.getPath('downloads')]
  }
}

export async function loadDiscoveryProfiles() {
  const { serialTheme, snapshot } = await import('./themeRegistry')
  return activeGameProfiles(await serialTheme(snapshot))
}

export async function discoverExtensionGames(sender: WebContents, generation: number, profiles: ReturnType<typeof activeGameProfiles>,
  apps: AppEntry[], picked: string | null, builtins: GameDiscoveryCandidate[], signal?: AbortSignal):
  Promise<Pick<GameDiscoveryResult, 'extensionCandidates' | 'warnings'>> {
  if (!profiles.length) return {extensionCandidates: [], warnings: picked ? ['当前没有启用的游戏适配扩展'] : []}
  let records: Awaited<ReturnType<typeof readGameInstallLocations>> = []
  if (!picked && profiles.some(profile => profile.recipe.uninstallNames?.length)) {
    try { records = await readGameInstallLocations(profiles.flatMap(profile => profile.recipe.uninstallNames ?? []), signal) }
    catch { signal?.throwIfAborted(); return {extensionCandidates: [], warnings: ['无法读取扩展游戏的安装记录，可选择游戏目录查找']} }
  }
  return {extensionCandidates: await review.discover(sender.id, generation, profiles, records, picked, gameRootPolicy(), apps, builtins, signal), warnings: []}
}

export type ApprovedExtensionGame = Awaited<ReturnType<ExtensionGameReview['confirm']>>
export async function importExtensionGame<T>(sender: WebContents, generation: number, token: string, useScreenshot: boolean,
  add: (game: ApprovedExtensionGame) => Promise<T>): Promise<T | null> {
  if (typeof token !== 'string' || typeof useScreenshot !== 'boolean') throw Error('游戏导入选项无效')
  const {candidate, profile} = review.pending(sender.id, generation, token)
  const {filePaths, canceled} = await dialog.showOpenDialog({
    title: '请选择你确认要启动的游戏程序', defaultPath: dirname(candidate.executablePath),
    filters: [{name: '游戏程序', extensions: ['exe']}], properties: ['openFile', 'dontAddToRecent']
  })
  if (canceled || !filePaths[0] || sender.isDestroyed()) return null
  if (candidate.source === 'registry') {
    const names = profile.recipe.uninstallNames ?? []
    const records = await readGameInstallLocations(names)
    if (!records.some(row => names.some(name => name.toLowerCase() === row.name.trim().toLowerCase()) &&
      normalizeGamePath(candidate.installDirectory) === normalizeGamePath(row.directory))) throw Error('游戏安装记录已变化，请重新查找')
  }
  const { serialTheme, snapshot } = await import('./themeRegistry')
  return serialTheme(async () => {
    const profiles = activeGameProfiles(await snapshot())
    return add(await review.confirm(sender.id, generation, token, profiles, filePaths[0], gameRootPolicy(), useScreenshot))
  })
}
