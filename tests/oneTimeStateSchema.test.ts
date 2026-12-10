import { describe, expect, it } from 'vitest'
import {
  emptyOneTimeStore,
  isOneTimeMigrationStore,
  type OneTimeTaskRecord
} from '@shared/oneTimeMigrations'
import {
  isUpgradeMigrationJournal,
  normalizeUpgradeMigrationPolicy,
  plannedOperations,
  type UpgradeMigrationJournal
} from '@shared/upgradeMigration'

/**
 * Durable formats are contracts: a journal that cannot prove its resolved
 * policy is not evidence, and an unknown stable-store schema is never treated
 * as an empty store (that would replay the introduction).
 */

const recipe = {
  schema: 3,
  version: '3.1.0',
  operations: ['discover-games', 'appearance', 'wallpapers'],
  appearance: {
    themeId: 'creators.signal-deck',
    clickWork: 'creators.signal-deck',
    launchWork: 'creators.signal-deck',
    hudSkin: 'creators.signal-deck'
  },
  wallpapers: { video: 'single', image: 'smart' }
}

function journal(overrides: Partial<UpgradeMigrationJournal> = {}): unknown {
  return {
    schema: 1,
    target: '3.1.0',
    from: '3.0.0',
    source: 'install',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    phase: 'complete',
    appearanceDone: true,
    fatalError: null,
    policy: recipe,
    tasks: [],
    operations: [
      { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
      { id: 'appearance', phase: 'done', attempts: 1, message: '' },
      { id: 'wallpapers', phase: 'done', attempts: 1, message: '', initialized: true }
    ],
    ...overrides
  }
}

function task(overrides: Partial<OneTimeTaskRecord> = {}): OneTimeTaskRecord {
  return {
    phase: 'done',
    attempts: 1,
    message: '',
    completedAt: '2026-12-02T00:00:00.000Z',
    ...overrides
  }
}

describe('legacy journal contract', () => {
  it('accepts a resolved completed journal and lists its planned operations', () => {
    expect(isUpgradeMigrationJournal(journal())).toBe(true)
    expect(plannedOperations(normalizeUpgradeMigrationPolicy(recipe)!)).toEqual([
      'discover-games', 'appearance', 'wallpapers'
    ])
  })

  it('rejects unresolved dependency manifests and unknown schemas', () => {
    const unresolved = {
      schema: 3,
      version: '3.1.2',
      baseline: '3.1.0',
      operations: ['repair-game-icons']
    }
    expect(isUpgradeMigrationJournal(journal({ policy: unresolved as never }))).toBe(false)
    expect(isUpgradeMigrationJournal(journal({ schema: 2 as never }))).toBe(false)
    expect(isUpgradeMigrationJournal(journal({ target: '3.1.1' }))).toBe(false)
  })
})

describe('stable store contract', () => {
  it('accepts the empty schema and a completed task checkpoint', () => {
    expect(isOneTimeMigrationStore(emptyOneTimeStore())).toBe(true)
    expect(isOneTimeMigrationStore({
      schema: 1,
      batches: {
        'introduction-3.1': {
          startedBy: '3.1.3',
          startedAt: '2026-12-01T00:00:00.000Z',
          completedBy: '3.1.3',
          completedAt: '2026-12-02T00:00:00.000Z',
          tasks: {
            'discover-games': task({ reviewed: true }),
            appearance: task(),
            wallpapers: task({ initialized: true, tasks: [] })
          }
        }
      },
      lastRun: {
        version: '3.1.3',
        from: null,
        completedAt: '2026-12-02T00:00:00.000Z',
        batches: ['introduction-3.1']
      }
    })).toBe(true)
  })

  it('accepts a durable activation marker and rejects an invalid one', () => {
    const record = task({
      phase: 'pending',
      completedAt: null,
      activatedAt: '2026-12-01T00:00:00.000Z'
    })
    const batch = {
      startedBy: '3.1.3',
      startedAt: '2026-12-01T00:00:00.000Z',
      completedBy: null,
      completedAt: null,
      tasks: { 'discover-games': record }
    }
    expect(isOneTimeMigrationStore({
      schema: 1,
      batches: { 'introduction-3.1': batch }
    })).toBe(true)
    expect(isOneTimeMigrationStore({
      schema: 1,
      batches: {
        'introduction-3.1': {
          ...batch,
          tasks: {
            'discover-games': { ...record, activatedAt: '' }
          }
        }
      }
    })).toBe(false)
  })

  it('rejects unknown schemas, invalid phases and oversized/duplicate task ids', () => {
    expect(isOneTimeMigrationStore({ schema: 2, batches: {} })).toBe(false)
    expect(isOneTimeMigrationStore({
      schema: 1,
      batches: {
        bad: {
          startedBy: '3.1.3',
          startedAt: '2026-12-01T00:00:00.000Z',
          completedBy: null,
          completedAt: null,
          tasks: { 'discover-games': task({ phase: 'unknown' as never }) }
        }
      }
    })).toBe(false)
    const duplicate = {
      id: 'same',
      appId: 'a',
      appName: 'a',
      wallpaperId: 'w',
      wallpaperName: 'w',
      file: 'image.png',
      kind: 'image',
      local: false,
      outcome: 'done',
      attempts: 1,
      error: null,
      completedAt: null
    }
    expect(isOneTimeMigrationStore({
      schema: 1,
      batches: {
        'introduction-3.1': {
          startedBy: '3.1.3',
          startedAt: '2026-12-01T00:00:00.000Z',
          completedBy: null,
          completedAt: null,
          tasks: { wallpapers: task({ initialized: true, tasks: [duplicate, duplicate] as never }) }
        }
      }
    })).toBe(false)
  })
})
