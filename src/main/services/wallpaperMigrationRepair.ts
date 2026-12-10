import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { isVideoFile } from '@shared/appEntry'
import {
  isUpgradeMigrationJournal,
  legacyNoSubjectReason,
  type UpgradeMigrationJournal,
  type UpgradeMigrationSingleReason,
  type UpgradeMigrationTask
} from '@shared/upgradeMigration'
import { compareVersions, isSemVerVersion } from '@shared/version'
import { AppStore, type LauncherConfig } from './appStore'
import { loadJsonSafe, writeFileAtomic } from './atomicFile'
import { log } from './logger'
import { applySingleDepth } from './upgradeWallpaperTasks'

/**
 * One-time repair for 3.1.0-beta.4/beta.5 ledgers that were finished while a
 * completed subject-recognition pass was recorded as a skipped wallpaper.
 *
 * Only an exact legacy recognition message is evidence. The current config must
 * still describe the same image with no layers and no explicit non-off depth
 * mode. An explicit off switch is only replaced when the app timestamp proves
 * it predates the batch finish; layers and other depth modes are never touched.
 * Automatic wallpaper rotation does not count as a depth edit. No image or
 * model is read.
 */
const JOURNAL_NAME = /^upgrade-migration-(.+)\.json$/

interface LegacyCandidate {
  file: string
  journal: UpgradeMigrationJournal
  task: UpgradeMigrationTask
  reason: UpgradeMigrationSingleReason
}

type RepairAction = 'single' | 'manual' | 'missing'

function currentItem(
  config: LauncherConfig,
  task: UpgradeMigrationTask
): { entry: LauncherConfig['apps'][number]; item: LauncherConfig['apps'][number]['wallpapers'][number] } | null {
  const entry = config.apps.find((item) => item.id === task.appId)
  const item = entry?.wallpapers.find((wallpaper) => wallpaper.id === task.wallpaperId)
  if (!entry || !item || item.file !== task.file || isVideoFile(item.file)) return null
  return { entry, item }
}

function repairAction(config: LauncherConfig, candidate: LegacyCandidate): RepairAction {
  const found = currentItem(config, candidate.task)
  if (!found) return 'missing'
  const depth = found.item.depth
  if (depth?.layers) return 'manual'
  const mode = depth?.settings?.mode
  if (mode === 'single') return 'single'
  // Any explicit non-off mode (smart/pair) is a deliberate user choice.
  if (mode !== undefined && mode !== 'off') return 'manual'
  if (mode === 'off') {
    const completed = Date.parse(candidate.task.completedAt ?? '')
    const updated = Date.parse(found.entry.updatedAt)
    // An explicit off switch could be the user's later choice. Only restore it
    // when both timestamps prove the app has not been edited since the batch.
    // Without reliable timing, leave it alone.
    if (!Number.isFinite(completed) || !Number.isFinite(updated) || updated > completed) return 'manual'
  }
  // No depth object at all is the untouched pre-migration state. Automatic
  // wallpaper rotation updates the app timestamp without touching depth, so
  // that timestamp is not evidence against an absent depth.
  return 'single'
}

async function readCandidates(dataDir: string, appVersion: string): Promise<LegacyCandidate[]> {
  let names: string[]
  try {
    names = await fs.readdir(dataDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const candidates: LegacyCandidate[] = []
  for (const name of names) {
    const match = JOURNAL_NAME.exec(name)
    if (!match) continue
    const target = match[1]
    if (!isSemVerVersion(target) || compareVersions(target, appVersion) > 0) continue
    const file = join(dataDir, name)
    try {
      if (!(await fs.lstat(file)).isFile()) continue
    } catch {
      continue
    }
    const result = await loadJsonSafe<unknown>(file)
    if (result.status !== 'ok' || !isUpgradeMigrationJournal(result.value) ||
        result.value.target !== target || result.value.phase !== 'complete') continue
    for (const task of result.value.tasks) {
      if (task.kind !== 'image' || task.outcome !== 'skipped') continue
      const reason = legacyNoSubjectReason(task.error)
      if (reason) candidates.push({ file, journal: result.value, task, reason })
    }
  }
  return candidates
}

export async function repairLegacyNoSubjectWallpapers(dataDir: string, appVersion: string): Promise<number> {
  const candidates = await readCandidates(dataDir, appVersion)
  if (!candidates.length) return 0
  const actions = new Map<UpgradeMigrationTask, RepairAction>()
  await AppStore.mutate(async (draft) => {
    for (const candidate of candidates) {
      const action = repairAction(draft, candidate)
      actions.set(candidate.task, action)
      if (action !== 'single') continue
      const found = currentItem(draft, candidate.task)!
      applySingleDepth(found.entry, found.item)
    }
  })

  const at = new Date().toISOString()
  const changed = new Set<UpgradeMigrationJournal>()
  let repaired = 0
  for (const candidate of candidates) {
    const action = actions.get(candidate.task)
    if (action !== 'single') continue
    candidate.task.outcome = 'done'
    candidate.task.error = null
    candidate.task.completedAt = at
    candidate.task.singleReason = candidate.reason
    changed.add(candidate.journal)
    repaired++
  }
  for (const journal of changed) {
    journal.updatedAt = at
    const file = candidates.find((candidate) => candidate.journal === journal)!.file
    try {
      await writeFileAtomic(file, JSON.stringify(journal, null, 2))
    } catch (error) {
      // Config is already durable. The next startup sees the one-layer depth
      // and can mark the old task done even if this history write failed.
      log('upgradeMigration: could not update a legacy no-subject ledger: ' + String(error))
    }
  }
  return repaired
}
