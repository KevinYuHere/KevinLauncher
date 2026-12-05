import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { normalizeGamePath, type GameDiscoveryCoverage } from '@shared/gameDiscovery'
import { runPowerShell } from './powershell'

export interface VolumeInventory {
  roots: string[]
  issues: GameDiscoveryCoverage['issues']
}

/** Drive letters include mapped and removable disks. mountvol also lists NTFS folder mounts. */
export async function windowsGameVolumes(signal: AbortSignal): Promise<VolumeInventory> {
  const output = await runPowerShell(String.raw`
$ErrorActionPreference = 'Stop'
$roots = New-Object 'System.Collections.Generic.List[string]'
$issues = New-Object 'System.Collections.Generic.List[object]'
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.DriveType -eq 'CDRom' -and -not $drive.IsReady) { continue }
  $roots.Add($drive.Name)
}
$mounts = & ([IO.Path]::Combine([Environment]::SystemDirectory, 'mountvol.exe'))
if ($LASTEXITCODE -ne 0) {
  $issues.Add(@{path='Windows';reason='无法枚举文件夹挂载点'})
} else {
  foreach ($line in $mounts) {
    if ($line -match '^\s+([A-Za-z]:\\.*)\s*$') { $roots.Add($Matches[1].Trim()) }
  }
}
ConvertTo-Json -InputObject @{roots=$roots.ToArray();issues=$issues.ToArray()} -Compress -Depth 4
`, { systemOnly: true, signal, timeout: 20_000 })
  const value = JSON.parse(output.replace(/^\uFEFF/, '')) as VolumeInventory
  if (!Array.isArray(value.roots) || !Array.isArray(value.issues)) throw new Error('磁盘列表无效')
  return value
}

export interface VolumeFileHint { filename: string; directory: string }
export interface GameVolumeIndex {
  hints: VolumeFileHint[]
  coverage: GameDiscoveryCoverage
  directories: number
}

function errorReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EACCES' || code === 'EPERM') return '没有读取权限'
  if (['ENOENT', 'ENODEV', 'ENXIO', 'EBUSY', 'UNKNOWN'].includes(code ?? '')) return '路径已移动、设备脱机或暂不可用'
  return code || (error instanceof Error ? error.message : '目录读取失败')
}

/** Index filenames only. Validation of the few matching layouts is separate. */
export async function indexGameVolumes(
  filenames: ReadonlySet<string>,
  signal: AbortSignal,
  progress: (root: string, directories: number, hints: readonly VolumeFileHint[]) => void,
  inventory: (signal: AbortSignal) => Promise<VolumeInventory> = windowsGameVolumes
): Promise<GameVolumeIndex> {
  signal.throwIfAborted()
  const coverage: GameDiscoveryCoverage = { roots: [], completedRoots: [], issues: [], issueCount: 0, complete: true }
  const issue = (path: string, reason: string): void => {
    coverage.complete = false
    coverage.issueCount++
    // Keep the IPC payload bounded even if an entire user profile is inaccessible.
    if (coverage.issues.length < 64) coverage.issues.push({ path, reason })
  }
  const hints: VolumeFileHint[] = []
  let directories = 0
  let listed: VolumeInventory
  try { listed = await inventory(signal) }
  catch (error) {
    signal.throwIfAborted()
    listed = { roots: [], issues: [{ path: 'Windows', reason: errorReason(error) }] }
  }
  for (const item of listed.issues) issue(item.path, item.reason)
  const rootNames = new Map<string, string>()
  for (const raw of listed.roots) {
    if (!isAbsolute(raw)) { issue(raw, '挂载路径无效'); continue }
    const path = resolve(raw)
    rootNames.set(normalizeGamePath(path), path)
  }
  if (!rootNames.size && !coverage.issueCount) issue('Windows', '没有找到可读取的已挂载卷')
  const physicalRoots = new Map<string, string>()
  const aliases = new Map<string, string[]>()
  const canonicalRoots: string[] = []
  for (const root of rootNames.values()) {
    signal.throwIfAborted()
    coverage.roots.push(root)
    try {
      const [stat, real] = await Promise.all([fs.stat(root, { bigint: true }), fs.realpath(root)])
      if (!stat.isDirectory()) { issue(root, '挂载位置不是目录'); continue }
      const id = stat.ino ? `${stat.dev}/${stat.ino}` : normalizeGamePath(real)
      if (!physicalRoots.has(id)) physicalRoots.set(id, root)
      const first = physicalRoots.get(id)!
      aliases.set(first, [...(aliases.get(first) ?? []), root])
      canonicalRoots.push(real)
    } catch (error) { issue(root, errorReason(error)) }
  }
  const coveredPath = (path: string): boolean => canonicalRoots.some(root => {
    const rel = relative(root, path)
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
  })
  let lastReport = 0
  const roots = [...physicalRoots.values()]
  const rootKeys = new Set([...rootNames.keys()])
  const visit = async (root: string): Promise<void> => {
    const pending = [root]
    let complete = true
    const unavailable = (path: string, reason: string): void => { complete = false; issue(path, reason) }
    progress(root, directories, hints)
    while (pending.length) {
      signal.throwIfAborted()
      const path = pending.pop()!
      try {
        const handle = await fs.opendir(path, { bufferSize: 128 })
        directories++
        for await (const entry of handle) {
          signal.throwIfAborted()
          const name = entry.name.toLowerCase()
          if (entry.isFile()) {
            if (filenames.has(name)) hints.push({ filename: name, directory: path })
          } else if (entry.isDirectory()) {
            const child = join(path, entry.name)
            if (!rootKeys.has(normalizeGamePath(child))) pending.push(child)
          } else if (entry.isSymbolicLink()) {
            // Physical targets on attached volumes are visited through their own tree.
            // Never recurse through aliases: junction cycles and external shares have no bound.
            const child = join(path, entry.name)
            if (rootKeys.has(normalizeGamePath(child))) continue
            try {
              const target = await fs.realpath(child)
              if (!coveredPath(target)) unavailable(child, '链接目标位于已枚举卷之外')
              else if (filenames.has(name) && (await fs.stat(child)).isFile()) {
                hints.push({ filename: name, directory: dirname(child) })
              }
            } catch (error) { unavailable(child, errorReason(error)) }
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        unavailable(path, errorReason(error))
      }
      if (Date.now() - lastReport > 350) {
        lastReport = Date.now()
        progress(root, directories, hints)
      }
    }
    if (complete) coverage.completedRoots!.push(...(aliases.get(root) ?? [root]))
  }
  // Two independent volumes may progress together. Each volume has one directory reader.
  const worker = async (): Promise<void> => {
    let root: string | undefined
    while ((root = roots.shift()) !== undefined) await visit(root)
  }
  await Promise.all([worker(), worker()])
  return { hints, coverage, directories }
}
