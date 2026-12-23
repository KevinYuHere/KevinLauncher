import { powerMonitor } from 'electron'
import type { ReminderCommand, ReminderEvent } from '@shared/dailyReminders'
import { DailyReminders } from '../services/dailyReminders'
import { ReminderClock } from '../services/reminderClock'
import { isQuitting, sendTrayNotification } from '../services/behavior'
import { sessionUnavailable } from '../services/windowActivity'
import { handleIpc } from './access'
import { broadcast, notifyAppsChanged, playTime, runtime } from './context'
import { currentDataGeneration, isDataRecoveryRequired, runWithDataAccess } from './dataAccess'

export function registerReminderIpc(): () => void {
  const emit = (event: ReminderEvent): void => broadcast('reminders:event', event)
  const service = new DailyReminders({
    generation: currentDataGeneration,
    running: () => runtime.list(),
    starting: id => runtime.isRunning(id),
    locked: () => isQuitting() || sessionUnavailable(),
    loadHistory: () => playTime.load(),
    lastPlay: (id, now) => playTime.lastPlay(id, now),
    send: (title, content, id) => sendTrayNotification(title, content, () => emit({ kind: 'open', id })),
    toast: text => emit({ kind: 'toast', text })
  })
  const clock = new ReminderClock(async () => {
    if (isDataRecoveryRequired()) return 0
    const { changed, next } = await runWithDataAccess('reminders:tick', () => service.tick())
    if (changed) emit({ kind: 'refresh' })
    return next
  })
  handleIpc('reminders:status', () => service.status())
  handleIpc('reminders:edit', async (_event, command: ReminderCommand) => {
    if (!command || typeof command !== 'object') throw new Error('提醒操作无效')
    const snapshot = await service.status(command)
    if (command.kind === 'settings' || command.kind === 'copy') notifyAppsChanged()
    if (command.kind !== 'test') clock.reload()
    return snapshot
  })
  runtime.onChanged(clock.wake)
  powerMonitor.on('resume', clock.wake)
  powerMonitor.on('unlock-screen', clock.wake)
  return clock.reload
}
