import {
  endfieldAccountKey, validateEndfieldAccountCheckpoints, type EndfieldHistoryCheckpoint
} from './endfieldHistoryApi'

export const ENDFIELD_SYNC_DIRECTORY = 'endfield-sync'
const CONTROL = /[\u0000-\u001f\u007f]/
const FINGERPRINT = /^[a-f0-9]{64}$/

export const ENDFIELD_STATE_VERSION = 1
export const ENDFIELD_STATE_ACCOUNTS = 32
const ENDFIELD_STATE_CHECKPOINTS = 10_000

export function isEndfieldSyncAppId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{1,64}$/i.test(value)
}

export interface StoredEndfieldAccount {
  accountKey: string
  uid: string
  serverId: string
  savedAt: number
  checkpoints: EndfieldHistoryCheckpoint[]
}

export interface StoredEndfieldState {
  version: typeof ENDFIELD_STATE_VERSION
  game: 'endfield'
  appId: string
  recordsDigest: string
  recordsCount: number
  accounts: StoredEndfieldAccount[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readStoredCheckpoint(
  value: unknown,
  key: string,
  uid: string,
  serverId: string
): EndfieldHistoryCheckpoint | undefined {
  if (!isRecord(value)) return undefined
  if (value.version !== 1 || value.game !== 'endfield' || value.accountKey !== key ||
      value.uid !== uid || value.serverId !== serverId) return undefined
  const category = value.category
  if (category !== 'character' && category !== 'weapon') return undefined
  const poolType = value.poolType
  if (typeof poolType !== 'string' || poolType.length > 128 || CONTROL.test(poolType)) return undefined
  const poolId = value.poolId === undefined ? undefined : value.poolId
  if (poolId !== undefined && (typeof poolId !== 'string' || !poolId || poolId.length > 200 || CONTROL.test(poolId))) {
    return undefined
  }
  const poolIds = value.poolIds === undefined ? undefined : value.poolIds
  if (poolIds !== undefined && (!Array.isArray(poolIds) || poolIds.length === 0 || poolIds.length > 100 ||
      poolIds.some((id) => typeof id !== 'string' || !id || id.length > 200 || CONTROL.test(id)))) {
    return undefined
  }
  if (poolId !== undefined && poolIds !== undefined) return undefined
  if (category === 'character' && poolIds !== undefined) return undefined
  if (category === 'weapon' && poolId === undefined && poolIds === undefined) return undefined
  // The API checks this key against its exact scope, including all merged weapon pool IDs.
  if (typeof value.key !== 'string' || !value.key || CONTROL.test(value.key)) return undefined
  if (typeof value.boundarySeqId !== 'string' || !/^\d{1,64}$/.test(value.boundarySeqId)) return undefined
  if (typeof value.completedAt !== 'number' || !Number.isSafeInteger(value.completedAt) || value.completedAt < 0) {
    return undefined
  }
  if (typeof value.pages !== 'number' || !Number.isSafeInteger(value.pages) || value.pages < 1) return undefined
  return {
    version: 1,
    game: 'endfield',
    accountKey: key,
    uid,
    serverId,
    category,
    poolType,
    ...(poolId !== undefined ? { poolId } : {}),
    ...(poolIds !== undefined ? { poolIds: [...poolIds] } : {}),
    key: value.key,
    boundarySeqId: value.boundarySeqId,
    completedAt: value.completedAt,
    pages: value.pages
  }
}

export function parseStoredState(value: unknown, appId: string, strict = false): StoredEndfieldState | undefined {
  if (!isRecord(value)) return undefined
  if (!isEndfieldSyncAppId(appId) || value.version !== ENDFIELD_STATE_VERSION || value.game !== 'endfield' || value.appId !== appId) {
    return undefined
  }
  if (typeof value.recordsDigest !== 'string' || !FINGERPRINT.test(value.recordsDigest)) return undefined
  if (typeof value.recordsCount !== 'number' || !Number.isSafeInteger(value.recordsCount) ||
      value.recordsCount < 0) return undefined
  if (!Array.isArray(value.accounts) || value.accounts.length > ENDFIELD_STATE_ACCOUNTS) return undefined
  const accounts: StoredEndfieldAccount[] = []
  for (const raw of value.accounts) {
    if (!isRecord(raw) || typeof raw.uid !== 'string' || typeof raw.serverId !== 'string' ||
        typeof raw.accountKey !== 'string' || raw.accountKey !== endfieldAccountKey(raw.uid, raw.serverId) ||
        typeof raw.savedAt !== 'number' || !Number.isSafeInteger(raw.savedAt) || raw.savedAt < 0 ||
        !Array.isArray(raw.checkpoints) || raw.checkpoints.length > ENDFIELD_STATE_CHECKPOINTS) {
      if (strict) return undefined
      continue
    }
    if (strict) {
      if (accounts.some(account => account.accountKey === raw.accountKey)) return undefined
      validateEndfieldAccountCheckpoints(raw.uid, raw.serverId, raw.checkpoints)
    }
    const checkpoints: EndfieldHistoryCheckpoint[] = []
    for (const checkpoint of raw.checkpoints) {
      const parsed = readStoredCheckpoint(checkpoint, raw.accountKey, raw.uid, raw.serverId)
      if (parsed) checkpoints.push(parsed)
      else if (strict) return undefined
    }
    accounts.push({
      accountKey: raw.accountKey,
      uid: raw.uid,
      serverId: raw.serverId,
      savedAt: raw.savedAt,
      checkpoints
    })
  }
  return {
    version: ENDFIELD_STATE_VERSION,
    game: 'endfield',
    appId,
    recordsDigest: value.recordsDigest,
    recordsCount: value.recordsCount,
    accounts
  }
}

/** Archive verification must report invalid records before publishing or restoring the snapshot. */
export function validateEndfieldSyncState(value: unknown, appId: string): void {
  if (!parseStoredState(value, appId, true)) throw new Error('终末地同步检查点文件格式无效')
}
