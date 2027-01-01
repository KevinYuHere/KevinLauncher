import { describe, expect, it } from 'vitest'
import {
  activeOneTimeTasks,
  eligibleTasks,
  ONE_TIME_BATCHES,
  oneTimePredicateAllows,
  oneTimeTaskAllows,
  oneTimeWindowAllows,
  type OneTimeBatchDescriptor,
  type OneTimeEligibilityContext,
  type OneTimePredicate,
  type OneTimeTaskPhase,
  type OneTimeTaskRecord
} from '@shared/oneTimeMigrations'

/**
 * The stable registry expresses per-task version windows without adding a new
 * version-specific ledger: a first eligible use (clean installs included), a
 * genuine source/target upgrade range, inclusive/omitted bounds and durable
 * resume outside a closed window.
 */

const introduction = ONE_TIME_BATCHES.find(batch => batch.id === 'introduction-3.1')!
const iconRepair = ONE_TIME_BATCHES.find(batch => batch.id === 'icon-repair-3.1.1')!

function context(
  appVersion: string,
  source: OneTimeEligibilityContext['source'] = null
): OneTimeEligibilityContext {
  return { appVersion, source }
}

function firstUse(
  start: string,
  extra: Partial<Extract<OneTimePredicate, { kind: 'first-eligible-use' }>> = {}
): OneTimePredicate {
  return { kind: 'first-eligible-use', start, ...extra }
}

function taskRecord(
  phase: OneTimeTaskPhase,
  extra: Partial<OneTimeTaskRecord> = {}
): OneTimeTaskRecord {
  return { phase, attempts: 0, message: '', completedAt: null, ...extra }
}

describe('one-time predicates', () => {
  it('admits any running build strictly newer than 3.0.0, with or without a receipt', () => {
    expect(introduction.when).toBeDefined()
    expect(oneTimePredicateAllows(introduction.when!, context('3.1.0'))).toBe(true)
    expect(oneTimePredicateAllows(introduction.when!, context('3.1.3'))).toBe(true)
    expect(oneTimePredicateAllows(introduction.when!, context('4.0.0'))).toBe(true)
    expect(oneTimePredicateAllows(introduction.when!, context('3.0.1'))).toBe(true)
    expect(oneTimePredicateAllows(introduction.when!, context('3.1.0-beta.4'))).toBe(true)
    expect(oneTimePredicateAllows(introduction.when!, context('3.0.0'))).toBe(false)
    expect(oneTimePredicateAllows(introduction.when!, context('3.0.0-beta.13'))).toBe(false)
    expect(oneTimePredicateAllows(introduction.when!,
      context('3.1.3', { from: '3.0.0', to: '3.1.3' }))).toBe(true)
  })

  it('admits the icon repair on first eligible use, including clean same-version data', () => {
    // Clean installs have no receipt; the historical repair handler is a no-op
    // when there is no matching imported entry.
    expect(oneTimePredicateAllows(iconRepair.when!, context('3.1.1'))).toBe(true)
    expect(oneTimePredicateAllows(iconRepair.when!, context('3.1.3'))).toBe(true)
    expect(oneTimePredicateAllows(iconRepair.when!, context('3.2.0'))).toBe(true)
    expect(oneTimePredicateAllows(iconRepair.when!,
      context('3.1.3', { from: '3.1.0', to: '3.1.3' }))).toBe(true)
    // The window starts at 3.1.1; older builds never become eligible.
    expect(oneTimePredicateAllows(iconRepair.when!,
      context('3.1.0', { from: '3.0.0', to: '3.1.0' }))).toBe(false)
    expect(oneTimePredicateAllows(iconRepair.when!, context('3.0.1'))).toBe(false)
  })

  it('uses inclusive start and end bounds and allows an omitted end', () => {
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.3' }, '3.0.9')).toBe(false)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.3' }, '3.1.0')).toBe(true)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.3' }, '3.1.3')).toBe(true)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.3' }, '3.1.4')).toBe(false)
    // No end: the task never expires.
    expect(oneTimeWindowAllows({ start: '3.1.0' }, '99.0.0')).toBe(true)
  })

  it('supports explicit exclusive start/end and legacy exclusive aliases', () => {
    expect(oneTimeWindowAllows({ start: '3.1.0', startExclusive: true }, '3.1.0')).toBe(false)
    expect(oneTimeWindowAllows({ start: '3.1.0', startExclusive: true }, '3.1.1')).toBe(true)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.3', endExclusive: true }, '3.1.3'))
      .toBe(false)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.3', endExclusive: true }, '3.1.2'))
      .toBe(true)
    // Legacy `after`/`before` remain exclusive lower/upper aliases.
    expect(oneTimeWindowAllows({ after: '3.0.0' }, '3.0.0')).toBe(false)
    expect(oneTimeWindowAllows({ after: '3.0.0' }, '3.0.1')).toBe(true)
    expect(oneTimeWindowAllows({ after: '3.0.0', before: '3.2.0' }, '3.2.0')).toBe(false)
    expect(oneTimeWindowAllows({ after: '3.0.0', before: '3.2.0' }, '3.1.9')).toBe(true)
  })

  it('rejects inverted, empty and malformed windows', () => {
    expect(oneTimeWindowAllows({ start: '3.2.0', end: '3.1.0' }, '3.1.5')).toBe(false)
    expect(oneTimeWindowAllows({ start: '3.1.0', startExclusive: true, end: '3.1.0' }, '3.0.9'))
      .toBe(false)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: '3.1.0' }, '3.1.0')).toBe(true)
    expect(oneTimeWindowAllows({ start: 'not-a-version' }, '3.1.0')).toBe(false)
    expect(oneTimeWindowAllows({ start: '3.1.0', end: 'nope' }, '3.1.0')).toBe(false)
    // A task must have a real start; an absent lower bound is not "endless".
    expect(oneTimeWindowAllows({ end: '3.2.0' }, '3.1.0')).toBe(false)
    expect(oneTimeWindowAllows(null as never, '3.1.0')).toBe(false)
    expect(oneTimePredicateAllows({ kind: 'unknown' } as never, context('3.1.0'))).toBe(false)
    expect(oneTimePredicateAllows(firstUse('3.1.0'), context('3.1.0'))).toBe(true)
  })

  it('compares pre-releases with the project semver ordering', () => {
    const window = { start: '3.1.0-beta.4', end: '3.1.0' }
    expect(oneTimeWindowAllows(window, '3.1.0-beta.3')).toBe(false)
    expect(oneTimeWindowAllows(window, '3.1.0-beta.4')).toBe(true)
    expect(oneTimeWindowAllows(window, '3.1.0-beta.5')).toBe(true)
    expect(oneTimeWindowAllows(window, '3.1.0')).toBe(true)
    expect(oneTimeWindowAllows(window, '3.1.1')).toBe(false)
    expect(oneTimeWindowAllows({ ...window, endExclusive: true }, '3.1.0')).toBe(false)
  })

  it('supports source ranges for genuine upgrades', () => {
    const ranged: OneTimePredicate = {
      kind: 'upgrade',
      start: '3.1.1',
      sourceStart: '3.0.0',
      sourceEnd: '3.1.0'
    }
    expect(oneTimePredicateAllows(ranged,
      context('3.1.2', { from: '3.1.0', to: '3.1.2' }))).toBe(true)
    expect(oneTimePredicateAllows(ranged,
      context('3.1.2', { from: '3.1.1', to: '3.1.2' }))).toBe(false)
    expect(oneTimePredicateAllows(ranged,
      context('3.1.2', { from: '3.0.0', to: '3.1.2' }))).toBe(true)
    expect(oneTimePredicateAllows(ranged,
      context('3.1.0', { from: '3.0.0', to: '3.1.0' }))).toBe(false)
    expect(oneTimePredicateAllows(ranged, context('3.1.2'))).toBe(false)
    // Legacy target/source aliases stay supported.
    expect(oneTimePredicateAllows({
      kind: 'upgrade',
      targetAtLeast: '3.1.1',
      sourceBefore: '3.1.1',
      sourceAtLeast: '3.0.0'
    }, context('3.1.2', { from: '3.1.0', to: '3.1.2' }))).toBe(true)
  })

  it('lets tasks in one batch have different independent windows', () => {
    const mixed: OneTimeBatchDescriptor = {
      id: 'mixed-window',
      when: firstUse('3.0.0', { startExclusive: true }),
      tasks: [
        { operation: 'discover-games', when: firstUse('3.1.0', { end: '3.1.0' }) },
        { operation: 'appearance', when: firstUse('3.2.0') }
      ]
    }
    expect(eligibleTasks(mixed, context('3.0.1'))).toEqual([])
    expect(eligibleTasks(mixed, context('3.1.0')).map(task => task.operation))
      .toEqual(['discover-games'])
    expect(eligibleTasks(mixed, context('3.2.0')).map(task => task.operation))
      .toEqual(['appearance'])
    // The task-specific rule wins over the batch default in both directions.
    expect(eligibleTasks(mixed, context('3.3.0')).map(task => task.operation))
      .toEqual(['appearance'])
    expect(oneTimeTaskAllows(mixed, mixed.tasks[0], context('3.2.0'))).toBe(false)

    // A task may also put the window directly on its descriptor. It then
    // overrides the batch default while keeping the batch entry kind.
    const direct: OneTimeBatchDescriptor = {
      id: 'direct-window',
      when: { kind: 'upgrade', start: '3.0.0', startExclusive: true, sourceAtLeast: '3.0.0' },
      tasks: [{ operation: 'repair-game-icons', start: '3.1.1', end: '3.1.3' }]
    }
    expect(eligibleTasks(direct,
      context('3.1.2', { from: '3.1.0', to: '3.1.2' }))).toEqual(direct.tasks)
    expect(eligibleTasks(direct,
      context('3.1.4', { from: '3.1.0', to: '3.1.4' }))).toEqual([])
    expect(eligibleTasks(direct, context('3.1.2'))).toEqual([])

    const directFirstUse: OneTimeBatchDescriptor = {
      id: 'direct-first-use',
      tasks: [{ operation: 'appearance', start: '3.1.0', startExclusive: true }]
    }
    expect(eligibleTasks(directFirstUse, context('3.1.0'))).toEqual([])
    expect(eligibleTasks(directFirstUse, context('3.1.1'))).toEqual(directFirstUse.tasks)
  })

  it('resumes started pending work outside its window and never reopens settled work', () => {
    const batch: OneTimeBatchDescriptor = {
      id: 'window-resume',
      tasks: [{ operation: 'discover-games', when: firstUse('3.1.0', { end: '3.1.0' }) }]
    }
    const started = taskRecord('pending', {
      activatedAt: '2026-12-01T00:00:00.000Z',
      attempts: 1
    })
    expect(activeOneTimeTasks(batch, { 'discover-games': started }, context('3.2.0')))
      .toEqual(batch.tasks)
    // A row created only by descriptor admission (no activation, no attempt)
    // is still unstarted and must not run after the window closes.
    const unstarted = taskRecord('pending')
    expect(activeOneTimeTasks(batch, { 'discover-games': unstarted }, context('3.2.0')))
      .toEqual([])
    // Settled work is not returned even when the window is still open.
    for (const phase of ['done', 'skipped'] as const) {
      const settled = taskRecord(phase, { activatedAt: '2026-12-01T00:00:00.000Z' })
      expect(activeOneTimeTasks(batch, { 'discover-games': settled }, context('3.1.0')))
        .toEqual([])
    }
  })

  it('gives every batch and task a stable id independent of the running version', () => {
    expect(ONE_TIME_BATCHES.map(batch => batch.id)).toEqual([
      'introduction-3.1', 'icon-repair-3.1.1'
    ])
    expect(introduction.tasks.map(task => task.operation)).toEqual([
      'discover-games', 'appearance', 'wallpapers'
    ])
    expect(iconRepair.tasks.map(task => task.operation)).toEqual(['repair-game-icons'])
    for (const batch of ONE_TIME_BATCHES) {
      expect(batch.id).not.toMatch(/^\d+\.\d+\.\d+/)
      for (const task of batch.tasks) {
        expect(task.when, `${batch.id}/${task.operation}`).toBeDefined()
      }
    }
    for (const task of introduction.tasks) {
      expect(task.when).toMatchObject({
        kind: 'first-eligible-use', start: '3.0.0', startExclusive: true
      })
    }
    expect(iconRepair.tasks[0].when).toMatchObject({
      kind: 'first-eligible-use', start: '3.1.1'
    })
    expect(iconRepair.tasks[0].when?.end).toBeUndefined()
  })
})
