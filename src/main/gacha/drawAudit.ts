import type { DrawAccount } from '@shared/drawAccounts'
import { accountKey } from '@shared/drawAccounts'
import type { GachaGame, GachaRecord } from '@shared/types'
import { endfieldServerScope } from './gachaIndex'
import { isNteGiftRecord } from './nteHistory'
import type { MiHoYoSyncCheckpoints } from './gachaSync'

export function drawOwner(r: GachaRecord): string {
  return accountKey(r.game, r.uid ?? '', endfieldServerScope(r))
}

export interface DrawAudit { synced?: number; conflicts?: number }
export type DrawLog = Record<string, DrawAudit>
export function readDrawLog(input: unknown): DrawLog {
  const result: DrawLog = {}
  if (input && typeof input === 'object') {
    for (const [key, row] of Object.entries(input)) {
      if (!key.startsWith('[') || !row || typeof row !== 'object') continue
      const { synced, conflicts } = row
      if (Number.isSafeInteger(synced) && synced > 0 || Number.isSafeInteger(conflicts) && conflicts > 0) {
        result[key] = {
          ...(Number.isSafeInteger(synced) && synced > 0 && { synced }),
          ...(Number.isSafeInteger(conflicts) && conflicts > 0 && { conflicts })
        }
      }
    }
  }
  return result
}

export function hasConflict(previous: GachaRecord, next: GachaRecord): boolean {
  const knownRank = (r: GachaRecord) => r.game === 'arknights' || r.rankType > 0
  return !!(previous.itemId && next.itemId && previous.itemId !== next.itemId) ||
    (knownRank(previous) && knownRank(next) && previous.rankType !== next.rankType)
}

export function drawAccounts(records: readonly GachaRecord[], game: GachaGame, log: DrawLog,
  checkpoints: MiHoYoSyncCheckpoints): DrawAccount[] {
  const accounts = new Map<string, DrawAccount>()
  for (const r of records) {
    if (r.game !== game) continue
    const key = drawOwner(r)
    let user = accounts.get(key)
    if (!user) {
      user = { key, uid: r.uid, server: endfieldServerScope(r), first: r.time, last: r.time,
        synced: log[key]?.synced, conflicts: log[key]?.conflicts ?? 0 }
      accounts.set(key, user)
    }
    if (r.time < user.first) user.first = r.time
    if (r.time > user.last) user.last = r.time
    if (game === 'nte') {
      const n = user.nte ??= { giftRows: 0, unclassifiedRows: 0, rolls: 0, forkItemRows: 0, forkItemQuantity: 0 }
      if (isNteGiftRecord(r)) n.giftRows++
      else if (r.gachaType === 'monopoly') n.rolls++
      else if (r.gachaType === 'fork') {
        n.forkItemRows++
        n.forkItemQuantity += r.count ?? 1
      } else n.unclassifiedRows++
    }
  }
  for (const c of Object.values(checkpoints)) {
    const user = accounts.get(accountKey(c.game, c.uid))
    if (user) user.synced = Math.max(user.synced ?? 0, c.completedAt)
  }
  return [...accounts.values()].sort((a, b) => b.last.localeCompare(a.last) || a.key.localeCompare(b.key))
}
