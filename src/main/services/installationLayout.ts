import { dirname } from 'node:path'
import { planDataMove, planInstallation, type DataCandidate, type ProgramCandidate } from './deploymentPlan'
import { currentDataDir, defaultDataDir, normalizeDataDir, realDirectoryPath } from './dataDir'
import { assertTrialInstallDirectory, trialBuild } from './buildIdentity'
import { normalizeInstallDir } from './install'

async function programCandidate(requested: string): Promise<ProgramCandidate> {
  const normalized = normalizeInstallDir(requested)
  assertTrialInstallDirectory(normalized)
  const dir = await realDirectoryPath(normalized)
  const source = await realDirectoryPath(dirname(process.execPath))
  return { dir, source }
}

async function dataCandidate(dataPath: string | undefined): Promise<DataCandidate> {
  const current = await realDirectoryPath(currentDataDir())
  const defaultDirectory = await realDirectoryPath(defaultDataDir())
  const inputDirectory = await realDirectoryPath(dataPath ?? current)
  if (trialBuild && current.toLowerCase() !== inputDirectory.toLowerCase()) {
    throw new Error('本地试用版只能使用固定的试用数据目录')
  }
  const existingPath = [current, defaultDirectory].some(
    (path) => path.toLowerCase() === inputDirectory.toLowerCase()
  )
  const target = !dataPath || existingPath
    ? inputDirectory
    : await realDirectoryPath(normalizeDataDir(dataPath))
  return { current, target }
}

export async function resolveInstallationLayout(requested: string, dataPath: string | undefined) {
  // Preserve the program-then-data order for filesystem errors and trial restrictions.
  const program = await programCandidate(requested)
  const data = await dataCandidate(dataPath)
  return planInstallation(program, data)
}

export async function resolveDataMoveTarget(path: string): Promise<string> {
  const target = await realDirectoryPath(normalizeDataDir(path))
  const program = await realDirectoryPath(dirname(process.execPath))
  return planDataMove(program, target)
}
