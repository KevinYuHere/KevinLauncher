import { BrowserWindow, dialog } from 'electron'
import { handleIpc } from './access'
import type { GachaUpdateResult, PetitManualSaveResult } from '@shared/types'
import type { PetitManualSubmission } from '@shared/petitManual'
import { AppStore } from '../services/appStore'
import { writeFileAtomic } from '../services/atomicFile'
import { TokenStore } from '../services/tokenStore'
import { log } from '../services/logger'
import { syncMiHoYoGacha } from '../gacha/mihoyo'
import { ArknightsAuthError, fetchArknightsGacha } from '../gacha/arknights'
import { readGachaArchive } from '../gacha/gachaFiles'
import { cancelHypergryphLogin, loginHypergryphToken, silentHypergryphToken } from '../gacha/hypergryphAuth'
import { scanWebCache } from '../gacha/urlSource'
import { gameInstallDirectory } from '../services/gameInstallDirectory'
import { isGachaGameId, isMiHoYoGameId } from '../gacha/newGames'
import { buildPetitManualRecords } from '../gacha/petitManual'
import { broadcast, gacha, notifyAppsChanged } from './context'
import { changeDrawPlan } from '../gacha/drawPlanStore'
import { saveReportImage } from './reportImage'
import { errorText } from './util'

const fetching = new Map<string, AbortController>()
export const gachaBusy = (appId: string) => fetching.has(appId)
const tokens = new TokenStore()

async function requireGame(appId: string, expected?: string, archived = false) {
  const entry = await AppStore.gameBinding(appId, archived)
  if (!entry.addonId) throw new Error('请先为这个应用绑定游戏模块，再获取抽卡记录')
  const addonId = String(entry.addonId)
  // Identity V intentionally has no gacha support. This must run before the
  // expected-game check so every direct IPC route reports the real reason even
  // when a route asks for a specific game.
  if (addonId === 'identityv') throw new Error('第五人格不提供抽卡记录')
  if (expected && addonId !== expected) throw new Error('这个应用绑定的游戏已变更，请重新打开抽卡记录')
  if (!isGachaGameId(addonId)) throw new Error('这个游戏模块不提供抽卡记录')
  return { ...entry, addonId }
}

export function cancelGachaFetches(): void {
  for (const controller of fetching.values()) controller.abort(new Error('启动器正在关闭'))
  cancelHypergryphLogin()
}

async function withFetch(appId: string, fetchAndSave: (signal: AbortSignal) => Promise<GachaUpdateResult>): Promise<GachaUpdateResult> {
  if (fetching.has(appId)) throw new Error('这个应用正在获取抽卡记录，请稍候')
  const controller = new AbortController()
  fetching.set(appId, controller)
  try {
    broadcast('gacha:progress', { appId, phase: 'fetching' })
    return await fetchAndSave(controller.signal)
  } finally {
    fetching.delete(appId)
    broadcast('gacha:progress', { appId, phase: 'done' })
  }
}

export function registerGachaIpc(historyBusy: (appId: string) => boolean = () => false): void {
  const ensureIdle = (id: string) => {
    if (gachaBusy(id) || historyBusy(id)) throw new Error('正在获取抽卡记录，请稍候')
  }
  handleIpc('gacha:stats', async (_e, appId: string) => {
    const entry = await requireGame(appId, undefined, true)
    return gacha.overview(appId, entry.addonId)
  })
  handleIpc('gacha:page', async (
    _e,
    appId: string,
    group: string,
    showSecond: boolean,
    offset: number,
    rank?: unknown
  ) => {
    const entry = await requireGame(appId, undefined, true)
    if (typeof group !== 'string' || !group.startsWith(`[${JSON.stringify(entry.addonId)},`)) {
      throw new Error('卡池列表已过期，请重新打开抽卡记录')
    }
    if (rank !== undefined && (typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 0 || rank > 6)) {
      throw new Error('稀有度筛选无效，请刷新后重试')
    }
    return gacha.page(appId, group, showSecond, offset, 40, rank as number | undefined)
  })
  handleIpc('gacha:ticket', (event, bytes: Uint8Array) =>
    saveReportImage(event, bytes, '出金纪念票根', 'KevinLauncher-出金纪念票根.png', 720))
  handleIpc('gacha:plan', async (_e, appId: string, account: string, rule: string, plan: unknown) => {
    await requireGame(appId)
    await AppStore.mutateApp(appId, entry => changeDrawPlan(entry, account, rule, plan))
    notifyAppsChanged()
  })
  handleIpc('gacha:clear', async (_e, appId: string, account?: string) => {
    const entry = await requireGame(appId)
    ensureIdle(appId)
    if (typeof account !== 'string') throw new Error('请先选择要清空的账号')
    await gacha.clear(appId, entry.addonId, account)
    broadcast('gacha:changed', appId)
  })

  handleIpc('gacha:updateMiHoYo', async (_e, appId: string, url: string, mode?: unknown) => {
    const entry = await requireGame(appId)
    const game = entry.addonId
    if (!isMiHoYoGameId(game)) throw new Error('这个应用不是米哈游游戏，无法同步抽卡记录')
    if (mode !== undefined && mode !== 'incremental' && mode !== 'full') {
      throw new Error('抽卡同步方式无效，请刷新后重试')
    }
    const syncMode = mode ?? 'incremental'
    return withFetch(appId, async (signal) => {
      const checkpoints = syncMode === 'incremental' ? await gacha.checkpoints(appId, game) : []
      const result = await syncMiHoYoGacha(game, url, appId, {
        mode: syncMode,
        checkpoints,
        onProgress: (info) => broadcast('gacha:progress', { appId, phase: 'fetching', ...info }),
        cancellation: signal
      })
      await requireGame(appId, game)
      signal.throwIfAborted()
      const added = await gacha.addWithSync(appId, result.records, result.checkpoints)
      log(`gacha: ${game} +${added} (fetched ${result.records.length}, ${result.mode}, ${result.pages} pages)`)
      broadcast('gacha:changed', appId)
      const total = await gacha.count(appId, game)
      const summary = result.mode === 'full' ? '全量同步完成' : '增量同步完成'
      const boundary = result.earlyStopped ? '（已到可信边界，即上次同步到的位置）' : ''
      return { added, total, message: `${summary}：新增 ${added} 条，共 ${total} 条${boundary}` }
    })
  })

  handleIpc('gacha:loginArknights', async (e, appId: string) => {
    // Validate the binding (including the Identity V denial) before announcing
    // a fetch or changing any fetch state.
    await requireGame(appId, 'arknights')
    return withFetch(appId, async (signal) => {
      await requireGame(appId, 'arknights')
      const key = `arknights:${appId}`

      const run = async (token: string): Promise<GachaUpdateResult> => {
        const records = await fetchArknightsGacha(token, appId, signal)
        await requireGame(appId, 'arknights')
        signal.throwIfAborted()
        const added = await gacha.add(appId, records, { online: true })
        log(`gacha: arknights +${added} (fetched ${records.length})`)
        broadcast('gacha:changed', appId)
        return { added, total: await gacha.count(appId, 'arknights') }
      }

      const remember = async (token: string, result: GachaUpdateResult): Promise<GachaUpdateResult> => {
        try {
          await tokens.set(key, token)
          return result
        } catch (error) {
          return { ...result, message: `记录已更新，但保存登录状态失败：${errorText(error)}` }
        }
      }

      // 1) reuse the cached token if it still works
      const cached = await tokens.get(key)
      if (cached) {
        try {
          return await run(cached)
        } catch (error) {
          if (!(error instanceof ArknightsAuthError)) throw error
          log(`gacha: cached login rejected (${error.message})`)
          await tokens.remove(key, cached)
        }
      }

      // 2) silently refresh from the persisted login session
      const silent = await silentHypergryphToken()
      signal.throwIfAborted()
      if (silent) {
        try {
          return await remember(silent, await run(silent))
        } catch (error) {
          if (!(error instanceof ArknightsAuthError)) throw error
        }
      }

      // 3) ask the user to log in
      const token = await loginHypergryphToken(BrowserWindow.fromWebContents(e.sender))
      signal.throwIfAborted()
      return remember(token, await run(token))
    })
  })

  handleIpc('gacha:scanUrl', async (_e, appId: string) => {
    const entry = await AppStore.findApp(appId)
    const addonId = entry?.addonId
    if (!addonId || !isMiHoYoGameId(addonId)) return null
    const gameDir = gameInstallDirectory(entry)
    return gameDir ? scanWebCache(gameDir, addonId) : null
  })

  handleIpc('gacha:export', async (_e, appId: string, account?: string) => {
    const entry = await requireGame(appId, undefined, true)
    const archive = await gacha.exportArchive(appId, entry.addonId, account)
    const name = entry.name.replace(/[\\/:*?"<>|]/g, '_')
    const result = await dialog.showSaveDialog({
      title: '导出抽卡记录',
      defaultPath: `gacha-${name}.${archive.format === 'uigf' ? 'uigf' : 'kl-gacha'}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return null
    await writeFileAtomic(result.filePath, archive.text)
    return { path: result.filePath, format: archive.format }
  })

  handleIpc('gacha:savePetitManual', async (
    _e,
    appId: string,
    submission: PetitManualSubmission
  ) => {
    // This is intentionally a separate, narrow entry: only an app currently
    // bound to Petit Planet can reach the existing manual decoder and store.
    // It never accepts a path, a URL or another game id.
    await requireGame(appId, 'petitplanet')
    ensureIdle(appId)
    const records = buildPetitManualRecords(appId, submission)
    await requireGame(appId, 'petitplanet')
    const added = await gacha.add(appId, records)
    broadcast('gacha:changed', appId)
    const stats = await gacha.stats(appId, 'petitplanet')
    const message = added > 0
      ? `已保存 ${added} 条星布谷地手动记录；当前共 ${stats.total} 条。`
      : `没有新增记录（相同内容已保存）；当前共 ${stats.total} 条。`
    const result: PetitManualSaveResult = { added, total: stats.total, stats, message }
    return result
  })

  handleIpc('gacha:import', async (_e, appId: string) => {
    const entry = await requireGame(appId)
    const result = await dialog.showOpenDialog({
      title: '导入抽卡记录',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    ensureIdle(appId)
    const records = await readGachaArchive(result.filePaths[0], appId, entry.addonId)
    await requireGame(appId, entry.addonId)
    ensureIdle(appId)
    const added = await gacha.add(appId, records)
    broadcast('gacha:changed', appId)
    return added
  })
}
