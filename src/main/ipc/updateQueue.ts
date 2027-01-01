import { powerMonitor } from 'electron'
import type { QueueChange } from '@shared/types'
import { UpdateQueue } from '../services/updateQueue'
import { AppStore } from '../services/appStore'
import { availableSpace } from '../services/diskSpace'
import { gameInstallDirectory } from '../services/gameInstallDirectory'
import { setPlayingLimit } from '../services/rateLimit'
import { trialBuild } from '../services/buildIdentity'
import { ReminderClock } from '../services/reminderClock'
import { isQuitting } from '../services/behavior'
import { handleIpc } from './access'
import { broadcast, runtime, updates } from './context'
import { isDataRecoveryRequired, launcherUpdateAccess, runWithDataAccess } from './dataAccess'
import { startGameUpdate } from './update'

export function registerQueueIpc() {
  const notify = () => broadcast('queue:changed')
  const queue = new UpdateQueue({
    running: () => runtime.occupiedIds(),
    busy: () => isQuitting() || launcherUpdateAccess.isActive() || updates.hasActiveWork(),
    changed: notify,
    cap: setPlayingLimit,
    start: async (entry, mode, beforeClaim) => {
      await startGameUpdate(entry, mode, beforeClaim)
      return updates.status(entry.id)
    }
  })
  const clock = new ReminderClock(async () => {
    if (trialBuild || isDataRecoveryRequired() || isQuitting()) return 0
    return runWithDataAccess('update:start', () => queue.tick())
  }, 'updateQueue')
  handleIpc('queue:capacity', async (_event, id: string) => {
    const app = await AppStore.findApp(id)
    const path = app && gameInstallDirectory(app)
    return path ? availableSpace(path) : null
  })
  handleIpc('queue:edit', async (_event, change?: QueueChange) => {
    if (change !== undefined) {
      if (trialBuild) throw new Error('模拟模式不执行游戏预约')
      await queue.edit(change)
      clock.reload()
    }
    return queue.snapshot()
  })
  runtime.onChanged(() => { queue.updateLimit(); clock.wake() })
  updates.onProgress(({ phase }) => {
    if (phase === 'done' || phase === 'error' || phase === 'paused') clock.wake()
  })
  powerMonitor.on('resume', clock.wake)
  return { reload: clock.reload, beforeManual: queue.takeManual.bind(queue), reserved: queue.reserved.bind(queue) }
}
