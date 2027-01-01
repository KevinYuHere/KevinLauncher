import { describe, expect, it, vi } from 'vitest'
import type { AppEntry, UpdateInfo, UpdateStatus } from '../src/shared/types'
import {
  afterGameTask, GameUpdateChecks, infoFor, mergeBackgroundInfo, updateInfoSource
} from '../src/renderer/src/gameUpdateChecks'

const game = {
  id: 'a', addonId: 'genshin', gameDirectory: 'C:/game', defaultLaunchMethodId: 'main',
  launchMethods: [{ id: 'main', targetPath: 'C:/game/game.exe', workingDirectory: '' }]
} as AppEntry
const info: UpdateInfo = {
  game: 'genshin', supported: true, hasUpdate: false, currentVersion: '1', latestVersion: '1',
  preDownloadVersion: '2', mainSizeBytes: 0, preDownloadSizeBytes: 120, preDownloadFinished: true
}
const repair = {
  ...info, localReuseChecked: true, preDownloadFinished: false, preDownloadRemainingBytes: 12, message: '缺失'
}
const batch = (day = '2026-12-15') => ({ day, reads: new Map<string, Promise<UpdateInfo>>() })

describe('scheduled game checks', () => {
  it('does one background lookup for matching targets, separate from other installs and manual checks', async () => {
    const read = vi.fn(async () => info)
    const checks = new GameUpdateChecks(read)
    const same = { ...game, id: 'b' }
    const other = { ...game, id: 'c', gameDirectory: 'D:/game' }
    const sweep = batch()
    const results = await Promise.all([game, same, other].map(entry => checks.check(entry, false, false, sweep)))
    expect(results.map(result => result?.info)).toEqual([info, info, info])
    expect(read.mock.calls).toHaveLength(2)
    await checks.check(game, false, false, batch())
    await checks.check({ ...game, name: 'renamed' }, false, false, batch())
    expect(read.mock.calls).toHaveLength(2)
    await checks.check(game, true, true)
    await checks.check(game, false, false, batch('2026-12-16'))
    expect(read.mock.calls).toHaveLength(4)
  })

  it('does not count an old directory scan as a check for the replacement install', async () => {
    const old = Promise.withResolvers<UpdateInfo>()
    const read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(info)
    const checks = new GameUpdateChecks(read)
    const first = checks.check(game, true, false)
    const replacement = { ...game, gameDirectory: 'D:/game' }
    const result = await checks.check(replacement, false, false, batch())
    expect(result?.info).toBe(info)
    expect(infoFor(game, result!)).toBeUndefined()
    old.resolve(repair)
    expect(await first).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('allows a rejected check to retry, drops superseded results and forgets removed entries', async () => {
    const old = Promise.withResolvers<UpdateInfo>()
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(old.promise).mockResolvedValue(info)
    const checks = new GameUpdateChecks(read)
    await expect(checks.check(game, false, false, batch())).rejects.toThrow('offline')
    const pending = checks.check(game, false, false, batch())
    checks.invalidate(game.id)
    old.resolve(info)
    expect(await pending).toBeNull()
    checks.retain(new Map())
    expect(await checks.check(game, false, false, batch())).toMatchObject({ info })
  })

  it('uses all Identity V install hints even with an explicit game directory', () => {
    const changed = { ...game, launchMethods: [{ ...game.launchMethods[0], workingDirectory: 'D:/new' }] }
    expect(updateInfoSource(game)).toBe(updateInfoSource(changed))
    const idv = { ...game, addonId: 'identityv' as const }
    expect(updateInfoSource(idv)).not.toBe(updateInfoSource({ ...changed, addonId: 'identityv' }))
  })

  it('preserves verified missing bytes only for the same versions and sizes', () => {
    expect(mergeBackgroundInfo(repair, info)).toEqual(repair)
    for (const next of [{ ...info, preDownloadVersion: '3' }, { ...info, preDownloadSizeBytes: 142 }, { ...info, supported: false }]) {
      expect(mergeBackgroundInfo(repair, next)).toBe(next)
    }
  })

  it('clears estimates on pause and never promotes failed repairs or an installer to an installed game', () => {
    const status: UpdateStatus = { appId: 'a', mode: 'preDownload', phase: 'paused', progress: 0, downloadedBytes: 0, totalBytes: 0 }
    expect(afterGameTask(repair, status)).toEqual({ ...info, preDownloadFinished: false })
    expect(afterGameTask(info, { ...status, phase: 'error' }).preDownloadFinished).toBe(false)
    expect(afterGameTask(repair, { ...status, phase: 'done' })).toEqual(info)
    expect(afterGameTask({ ...info, game: 'identityv' }, { ...status, phase: 'done', mode: 'update' }))
      .toMatchObject({ installerReady: true, currentVersion: '1', preDownloadVersion: null })
  })
})
