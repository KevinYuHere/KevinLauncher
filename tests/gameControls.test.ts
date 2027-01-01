import { expect, it } from 'vitest'
import type { UpdateInfo, UpdateMode, UpdatePhase, UpdateStatus } from '../src/shared/types'
import { gameControls } from '../src/renderer/src/gameControls'

function job(phase: UpdatePhase, mode: UpdateMode = 'update', progress = 0.35): UpdateStatus {
  return { appId: 'app', phase, mode, progress, downloadedBytes: 35, totalBytes: 100 }
}
const game = { identityV: false, running: false }
const info = { hasUpdate: true, preDownloadVersion: 'next' } as UpdateInfo

it('keeps the running and starting controls above update and pre-download actions', () => {
  const base = { ...game, running: true, status: job('checking'), info }
  expect(gameControls(base).primary).toEqual({ action: 'stop', label: '停止', progress: null, idle: false })
  expect(gameControls({ ...base, starting: true }).primary.action).toBe('starting')
})

it('gives the cap ownership of the pre-download without changing the launch command', () => {
  const pending = { ...game, info: { ...info, hasUpdate: false } }
  expect(gameControls({ ...pending, status: null }).primary).toMatchObject({ action: 'launch', ring: 'pre', idle: true })
  for (const phase of ['checking','downloading','extracting','paused'] as const) {
    const status = job(phase, 'preDownload')
    expect(gameControls({ ...pending, status }).primary).toMatchObject({ action: 'launch', ring: 'pre', idle: false })
    expect(gameControls({ ...game, info, status }).primary.action).toBe('update')
  }
  expect(gameControls({ ...pending, status: job('done', 'preDownload') }).primary.ring).toBeUndefined()
  expect(gameControls({ ...pending, status: null, info: { ...pending.info, preDownloadFinished: true } }).preAvailable).toBe(false)
})

it('preserves the update and verification labels including the zero-progress boundaries', () => {
  const draw = (status: UpdateStatus | null) => gameControls({ ...game, info, status }).primary
  expect(draw(null).label).toBe('开始更新')
  expect(draw(job('extracting','update',0)).label).toBe('安装中…')
  expect(draw(job('paused'))).toMatchObject({ label: '已暂停', action: 'update', ring: 'update' })
  expect(draw({ ...job('checking'), mainProgress: 1 }).label).toBe('校验 35%')
  expect(draw({ ...job('checking'), mainProgress: 0 }).label).toBe('检查中…')
})

it('keeps the login tool separate and never opens a cached installer instead of resuming', () => {
  const tool = { ...game, identityV: true, info: { ...info, installerReady: true, installerRef: {} } as UpdateInfo }
  const paused = gameControls({ ...tool, status: job('paused') })
  expect(paused.primary).toMatchObject({ action: 'launch', idle: true })
  expect(paused.independent).toEqual({ label: '已暂停 · 35%', updating: true, disabled: false, installer: undefined })
  expect(gameControls({ ...tool, status: job('extracting') }).independent?.disabled).toBe(true)
  expect(gameControls({ ...tool, status: null }).independent?.installer).toBe(tool.info.installerRef)
})
