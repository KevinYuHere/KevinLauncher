import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { RunningApp } from '../src/shared/types'
import { DailyReminders } from '../src/main/services/dailyReminders'
import { AppStore } from '../src/main/services/appStore'
import { PlayTimeStore } from '../src/main/services/playTimeStore'
import { ReminderClock } from '../src/main/services/reminderClock'

const test = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => test.dir, getVersion: () => '3.1.6', isPackaged: true } }))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))

const time = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)
const at = (day: number, hour: number, minute = 0) => vi.setSystemTime(time(day, hour, minute))
let running: RunningApp[]
let play: PlayTimeStore
let generation = 0
const send = vi.fn()
const toast = vi.fn()
const make = () => new DailyReminders({
  running: () => running,
  starting: () => false, locked: () => false, generation: () => generation,
  loadHistory: () => play.load(), lastPlay: (id, now) => play.lastPlay(id, now), send, toast
})
let service: DailyReminders
const enable = (id = 'a') => service.status({ kind: 'settings', id, patch: { enabled: true } })
const reason = async (id = 'a') => (await service.status()).apps.find(a => a.id === id)?.reason
const playSession = async (start: Date, end: Date, durationSec = 60) => {
  await play.addSession({ appId: 'a', startUtc: start.toISOString(), endUtc: end.toISOString(), durationSec })
}

beforeEach(async () => {
  test.dir = await fs.mkdtemp(join(tmpdir(), 'kl-reminder-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  at(2, 15)
  send.mockReset()
  toast.mockReset()
  running = []
  play = new PlayTimeStore()
  service = make()
  await fs.writeFile(AppStore.file(), JSON.stringify({ version: 14, apps: [
    { id: 'a', name: '原神' }, { id: 'b', name: '第二个游戏' }, { id: 'c', name: '工具' }
  ] }))
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await play.flush()
  await fs.rm(test.dir, { recursive: true, force: true })
})

describe('daily reminder integration', () => {
  it('does not start polling or write anything for existing installs with no opt-in', async () => {
    expect((await service.tick()).next).toBe(0)
    expect((await service.status()).apps.every(a => !a.configured)).toBe(true)
    expect(await fs.readdir(test.dir)).toEqual(['config.json'])
  })

  it('copies only rules and leaves target skips, source and global options intact', async () => {
    await enable('b')
    await service.status({ kind: 'options', patch: { showNames: true } })
    await service.status({ kind: 'skip', id: 'b' })
    await service.status({ kind: 'settings', id: 'a', patch: {
      enabled: true, reset: 240, at: 1140, lead: 47, urgent: true
    } })
    at(2, 16)
    const result = await service.status({ kind: 'copy', id: 'b', sourceId: 'a' })
    expect(result.apps[1].rule).toEqual(result.apps[0].rule)
    expect(result.apps[1].reason).toBe('skipped')
    expect(result.options.showNames).toBe(true)
    expect((await AppStore.getApp('b')).dailyReminder?.since).toBe(Date.now())
    expect((await AppStore.getApp('a')).dailyReminder?.since).toBe(time(2, 15).getTime())
    await service.status({ kind: 'undo', id: 'b' })
    expect(await reason('b')).toBe('scheduled')
    await AppStore.mutate(c => { c.apps = c.apps.filter(a => a.id !== 'a') })
    await expect(service.status({ kind: 'copy', id: 'b', sourceId: 'a' })).rejects.toThrow()
  })

  it('rejects malformed patches without touching configuration', async () => {
    await enable()
    const before = await fs.readFile(AppStore.file(), 'utf8')
    for (const patch of [{ at: 1440 }, { reset: -1 }, { lead: 0 }, { lead: 1.5 }, { at: 0, since: 0 }]) {
      await expect(service.status({ kind: 'settings', id: 'a', patch })).rejects.toThrow()
    }
    await expect(service.status({ kind: 'options', patch: { from: 480 } })).rejects.toThrow()
    expect(await fs.readFile(AppStore.file(), 'utf8')).toBe(before)
  })

  it('submits one Windows batch before any toast and deduplicates across restarts', async () => {
    await enable()
    await enable('b')
    await service.status({ kind: 'options', patch: { toast: true } })
    await service.status({ kind: 'test', id: 'a' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(toast).not.toHaveBeenCalled()
    at(2, 20)
    await Promise.all([service.tick(), service.tick()])
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][1]).toContain('2 款应用')
    expect(send.mock.calls[1][1]).not.toContain('原神')
    expect(send.mock.invocationCallOrder[1]).toBeLessThan(toast.mock.invocationCallOrder[0])
    service = make()
    await service.tick()
    expect(await reason()).toBe('sent')
    expect(send).toHaveBeenCalledTimes(2)
    await service.status({ kind: 'snooze', id: 'a' })
    expect((await service.tick()).next).toBe(time(2, 20, 15).getTime())
    at(2, 20, 15)
    await service.tick()
    expect(send).toHaveBeenCalledTimes(3)
    await expect(service.status({ kind: 'snooze', id: 'a' })).rejects.toThrow()
  })

  it('submits the second reminder once across restarts, even during quiet time and another game', async () => {
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: true, reset: 240, urgent: true } })
    at(2, 20)
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
    expect((await service.status()).apps[0].nextAutomatic).toBe(time(3, 3, 30).getTime())
    await enable('b')
    running = [{ appId: 'b', confirmed: true, activeSince: time(2, 21).toISOString() } as RunningApp]
    service = make()
    at(3, 3, 29)
    expect((await service.tick()).next).toBe(time(3, 3, 30).getTime())
    at(3, 3, 30)
    await Promise.all([service.tick(), service.tick()])
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0]).toContain('即将重置')
    service = make()
    at(3, 3, 40)
    await service.tick()
    at(3, 8)
    await service.tick()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it.each(['play', 'skip', 'pause', 'disable'])('suppresses the second notification after %s', async action => {
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: true, urgent: true } })
    at(2, 20)
    await service.tick()
    at(2, 21)
    if (action === 'play') await playSession(time(2, 20, 1), time(2, 20, 2))
    if (action === 'skip') await service.status({ kind: 'skip', id: 'a' })
    if (action === 'pause') await service.status({ kind: 'options', patch: { paused: true } })
    if (action === 'disable') await service.status({ kind: 'settings', id: 'a', patch: { urgent: false } })
    at(2, 23, 30)
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
  })

  it.each([1200, 1410])('merges delayed or coincident ordinary and urgent notifications at %i', async minute => {
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: true, at: minute, urgent: true } })
    at(2, 23, 30)
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][0]).toContain('即将重置')
    service = make()
    at(3, 8)
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
  })

  it('keeps a later ordinary time when the urgent notification is first', async () => {
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: true, at: 1320, urgent: true, lead: 180 } })
    at(2, 21)
    await service.tick()
    expect((await service.status()).apps[0].nextAutomatic).toBe(time(2, 22).getTime())
    at(2, 22)
    await service.tick()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][0]).toContain('即将重置')
    expect(send.mock.calls[1][0]).not.toContain('即将重置')
  })

  it('retries a failed urgent submission without losing the ordinary receipt', async () => {
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: true, urgent: true } })
    at(2, 20)
    await service.tick()
    at(2, 23, 30)
    send.mockImplementationOnce(() => { throw new Error('no tray') })
    await service.tick()
    expect(await reason()).toBe('failed')
    service = make()
    at(2, 23, 31)
    await service.tick()
    expect(send.mock.calls[2][0]).toContain('即将重置')
    expect(await reason()).toBe('sent')
  })

  it('retries a synchronous Windows failure but never sends toast alone', async () => {
    await enable()
    await service.status({ kind: 'options', patch: { toast: true } })
    at(2, 20)
    send.mockImplementationOnce(() => { throw new Error('tray missing') })
    expect((await service.tick()).next).toBe(time(2, 20, 1).getTime())
    expect(await reason()).toBe('failed')
    expect(toast).not.toHaveBeenCalled()
    at(2, 20, 1)
    await service.tick()
    expect(await reason()).toBe('sent')
    expect(toast).toHaveBeenCalledOnce()
  })

  it('keeps unconfirmed launches distinct from confirmed sessions and counts a running game across reset', async () => {
    await enable()
    at(2, 20)
    running = [{ appId: 'a', confirmed: false, starting: true } as RunningApp]
    await service.tick()
    expect(await reason()).toBe('starting')
    running[0].starting = false
    expect(await reason()).toBe('ready')
    running = [{ appId: 'a', confirmed: true, activeSince: time(2, 19).toISOString() } as RunningApp]
    await service.tick()
    at(3, 0)
    await service.tick()
    running = []
    service = make()
    at(3, 21)
    expect(await reason()).toBe('played')
    expect(send).not.toHaveBeenCalled()
  })

  it('does not count an interval ending exactly at reset or one in the future', async () => {
    await enable()
    await playSession(time(1, 23, 59), time(2, 0))
    await playSession(time(3, 13), time(3, 14))
    at(2, 20)
    expect(await reason()).toBe('ready')
    await playSession(time(1, 23, 59), time(2, 0, 1))
    expect(await reason()).toBe('played')
  })

  it('uses the configured urgent minute through both blockers, after a long absence', async () => {
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: true, reset: 240, lead: 37, urgent: true } })
    await enable('b')
    running = [{ appId: 'b', confirmed: true, activeSince: time(27, 22).toISOString() } as RunningApp]
    at(28, 3, 20)
    expect((await service.tick()).next).toBe(time(28, 3, 23).getTime())
    expect(send).not.toHaveBeenCalled()
    at(28, 3, 23)
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1]).toContain('04:00')
  })

  it('does not revive a snooze after opting out, and skips missing targets after a data switch', async () => {
    await enable()
    at(2, 20)
    await service.tick()
    await service.status({ kind: 'snooze', id: 'a' })
    at(2, 20, 2)
    await service.status({ kind: 'settings', id: 'a', patch: { enabled: false } })
    await enable()
    at(2, 20, 16)
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
    await AppStore.mutate(c => { c.apps = c.apps.filter(a => a.id !== 'a') })
    generation++
    at(3, 20)
    expect((await service.tick()).next).toBe(0)
    expect(send).toHaveBeenCalledOnce()
  })

  it('never submits a batch if the durable reservation cannot be written', async () => {
    await enable()
    at(2, 20)
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk error'))
    await expect(service.tick()).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    expect(await reason()).toBe('ready')
  })

  it('rechecks after reservation when the target starts and releases the reservation', async () => {
    await enable()
    at(2, 20)
    const read = AppStore.reminderConfig.bind(AppStore)
    vi.spyOn(AppStore, 'reminderConfig').mockImplementationOnce(read).mockImplementationOnce(() => {
      running = [{ appId: 'a', starting: true } as RunningApp]
      return read()
    })
    await service.tick()
    expect(send).not.toHaveBeenCalled()
    running = []
    await service.tick()
    expect(send).toHaveBeenCalledOnce()
  })

  it('fails closed on unsupported ledger and history data, keeping both files intact', async () => {
    await enable()
    const history = join(test.dir, 'playtime.json')
    const ledger = join(test.dir, 'daily-reminders.json')
    const value = '{"version":900}'
    await fs.writeFile(history, value)
    play = new PlayTimeStore()
    at(2, 20)
    await service.tick()
    expect(await reason()).toBe('unknown')
    await fs.writeFile(ledger, value)
    generation++
    await expect(service.tick()).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    for (const file of [history, ledger]) expect(await fs.readFile(file, 'utf8')).toBe(value)
  })

  it('coalesces timer wakes and becomes idle with no active rule', async () => {
    vi.useRealTimers()
    vi.useFakeTimers()
    const check = vi.fn().mockResolvedValueOnce(Date.now() + 10000).mockResolvedValue(0)
    const clock = new ReminderClock(check)
    clock.wake()
    expect(vi.getTimerCount()).toBe(0)
    clock.reload()
    clock.wake()
    await vi.advanceTimersByTimeAsync(55)
    expect(check).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    clock.wake()
    await vi.advanceTimersByTimeAsync(55)
    clock.wake()
    expect(check).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
