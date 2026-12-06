import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { AddonId, AppEntry, LaunchMethod } from '@shared/types'
import { defaultLaunchMethod } from '@shared/appEntry'
import {
  normalizeGamePath,
  type GameDiscoveryCandidate
} from '@shared/gameDiscovery'
import { isMediaFilename } from '@shared/mediaReferences'
import { AppStore } from './appStore'
import { identityVGameRoot, verifyGameDirectory } from './gameDiscovery'
import { sha256Bytes } from './hash'
import { IconStore } from './icon'
import { scanInstalledGames } from './installedGameScan'
import { log } from './logger'
import { psQuote, runPowerShell } from './powershell'

/**
 * Icons for the two discovered games whose Windows shell icon is not the game
 * icon:
 *
 * - Identity V is launched through the separate idv-login BAT. Its real game
 *   root contains `dwrg.exe`; the launcher directory must never be used.
 * - Petit Planet's `app.getFileIcon(path, {size:'large'})` returned the generic
 *   executable icon, while `ExtractAssociatedIcon` returns the real game art.
 *
 * No game art is shipped. The icon is extracted from the verified game files on
 * this machine with one short System.Drawing command. Everything else keeps the
 * previous Electron shell extraction.
 */
export type DiscoveredGameIconAddon = 'identityv' | 'petitplanet'

const IDV_LOGIN_BAT = '点我启动工具.bat'
const IDV_MONITOR_PROCESS = 'dwrg.exe'
const PETIT_PLANET_EXE = 'PetitPlanet.exe'

/**
 * Exact PNG bytes emitted by Electron 44 `app.getFileIcon(target, {size:'large'})`
 * for the two shell-default icons reported by the user. These known signatures
 * are machine-specific, so repair also compares against the current shell
 * extraction (below). An unknown image is always treated as a user choice.
 */
const LEGACY_SHELL_DEFAULT_SHA256: Record<DiscoveredGameIconAddon, string> = {
  identityv: '5cef9835857810ef4b632e5c0547456b89aa1d5132fa2bd3d386537296e05f20',
  petitplanet: 'f9bf91e178eaf0b66e1e05a6179490abbeacda28be134adeec6e7394d8c81cbd'
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

function localAbsolutePath(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value || value.length > 32_767 || value.includes('\0')) return null
  if (/^[\\/]{2}/.test(value)) return null
  if (!isAbsolute(value)) return null
  return resolve(value)
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * Only the exact default launch shapes owned by these add-ons use the game
 * extraction. A custom launcher, another add-on or a changed argument keeps the
 * normal shell extraction.
 */
function knownGameIconAddon(
  addonId: AddonId | null | undefined,
  method: Pick<LaunchMethod, 'targetPath' | 'arguments'> | null | undefined
): DiscoveredGameIconAddon | null {
  if (!addonId || !method) return null
  const target = method.targetPath?.trim()
  if (!target) return null
  const name = basename(target).toLowerCase()
  const args = (method.arguments ?? '').trim()
  if (addonId === 'identityv' && name === IDV_LOGIN_BAT.toLowerCase() && args === '--open-ui') {
    return 'identityv'
  }
  if (addonId === 'petitplanet' && name === PETIT_PLANET_EXE.toLowerCase() && args === '') {
    return 'petitplanet'
  }
  return null
}

/** One silent System.Drawing command; stdout is only the PNG base64. */
function iconExtractionScript(targetPath: string): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$path = ${psQuote(targetPath)}
if ([IO.Path]::GetExtension($path) -ieq '.ico') {
  $icon = New-Object System.Drawing.Icon -ArgumentList $path
} else {
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
}
if ($null -eq $icon) { throw 'No icon was found' }
$bitmap = $icon.ToBitmap()
$stream = New-Object System.IO.MemoryStream
try {
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  [Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))
} finally {
  $stream.Dispose()
  $bitmap.Dispose()
  $icon.Dispose()
}
`
}

async function extractIconPng(targetPath: string): Promise<Buffer> {
  const output = await runPowerShell(iconExtractionScript(targetPath), {
    timeout: 10_000,
    maxBuffer: 4 * 1024 * 1024
  })
  const encoded = output.replace(/\s+/g, '')
  if (!encoded) throw new Error('icon extraction returned no data')
  return Buffer.from(encoded, 'base64')
}

/**
 * `dwrg.ico` is the preferred real Identity V icon; the verified `dwrg.exe` is
 * the fallback. Petit Planet uses the verified executable itself.
 */
async function extractDiscoveredGameIcon(
  addonId: DiscoveredGameIconAddon,
  root: string
): Promise<Buffer | null> {
  const targets: string[] = []
  if (addonId === 'identityv') {
    const icon = join(root, 'dwrg.ico')
    if (await isFile(icon)) targets.push(icon)
    const executable = join(root, IDV_MONITOR_PROCESS)
    if (await isFile(executable)) targets.push(executable)
  } else {
    const executable = join(root, PETIT_PLANET_EXE)
    if (await isFile(executable)) targets.push(executable)
  }
  for (const target of targets) {
    try {
      return await extractIconPng(target)
    } catch (error) {
      log(`discoveredGameIcons: could not extract ${addonId} icon from ${basename(target)}: ${messageOf(error)}`)
    }
  }
  return null
}

/**
 * Supplementary provenance check for the pre-existing auto-import. The known
 * SHA-256 values above came from one machine; this compares the stored image
 * with the current shell extraction for the same default launch shape. A user
 * icon is only ever replaced when it is byte-identical to that generic default.
 */
async function isCurrentShellDefaultIcon(targetPath: string, icon: Buffer): Promise<boolean> {
  try {
    const image = await app.getFileIcon(targetPath, { size: 'large' })
    return !image.isEmpty() && image.toPNG().equals(icon)
  } catch {
    return false
  }
}

/**
 * Resolve and store the default icon for a newly added/easily reset app.
 *
 * Known add-ons extract from the verified actual game root. Other apps keep the
 * normal Electron shell extraction and its existing best-effort behavior. A
 * known entry without a verified game root gets no icon rather than the wrong
 * launcher/BAT icon.
 */
export async function applyImportedAppIcon(entry: AppEntry): Promise<void> {
  const method = defaultLaunchMethod(entry)
  const target = method?.targetPath?.trim() ?? ''
  const addonId = knownGameIconAddon(entry.addonId, method)
  if (addonId) {
    const root = addonId === 'identityv'
      ? await identityVGameRoot(entry.gameDirectory)
      : await verifyGameDirectory(
        'petitplanet',
        entry.gameDirectory?.trim() || (target ? dirname(target) : '')
      )
    if (!root) {
      entry.iconFile = null
      return
    }
    try {
      const png = await extractDiscoveredGameIcon(addonId, root)
      entry.iconFile = png ? await IconStore.savePng(png) : null
    } catch (error) {
      log(`discoveredGameIcons: could not save ${addonId} icon: ${messageOf(error)}`)
      entry.iconFile = null
    }
    return
  }

  entry.iconFile = null
  if (!target) return
  try {
    const image = await app.getFileIcon(target, { size: 'large' })
    if (!image.isEmpty()) entry.iconFile = await IconStore.savePng(image.toPNG())
  } catch {
    /* icon extraction is best-effort */
  }
}

/** A legacy entry whose launch shape proves which game's default icon it used. */
interface LegacyIconTarget {
  addonId: DiscoveredGameIconAddon
  /** The default launch path exactly as stored; compared again at commit time. */
  targetPath: string
}

function legacyIconTarget(entry: AppEntry): LegacyIconTarget | null {
  const method = defaultLaunchMethod(entry)
  const addonId = knownGameIconAddon(entry.addonId, method)
  if (!addonId || !method) return null
  const targetPath = method.targetPath?.trim() ?? ''
  if (!localAbsolutePath(targetPath)) return null
  return { addonId, targetPath }
}

async function readIconFile(name: string): Promise<Buffer | null> {
  if (!isMediaFilename(name)) return null
  try {
    return await fs.readFile(join(IconStore.dir(), name))
  } catch {
    return null
  }
}

interface LegacyRepairCandidate {
  id: string
  addonId: DiscoveredGameIconAddon
  targetPath: string
  /** Game directory as read before the scan; a concurrent edit keeps its value. */
  gameDirectory: string | null
  iconFile: string | null
  iconHash: string | null
  /** True when the stored icon is the shell default for this launch shape. */
  legacyIcon: boolean
  /** Verified body before repair; null means tracking is missing. */
  configuredRoot: string | null
  /** Body used for the extracted icon (configured or newly verified). */
  iconRoot: string | null
  /** Body to write for Identity V tracking, only when one was resolved. */
  trackingRoot: string | null
  /** Fill `dwrg.exe` when the verified body already exists but tracking is empty. */
  repairMonitorNames: boolean
  iconBytes: Buffer | null
}

let activeRepair: Promise<number> | undefined

/**
 * One-time/version migration hook for users who already auto-imported these
 * games. The function is idempotent and returns the number of changed entries.
 *
 * Safety properties:
 * - Identity V entries without a verified body get the scanner's unique real
 *   game root and `dwrg.exe` monitoring; the launcher directory is never used.
 * - A valid explicitly configured game root is never overwritten. If only its
 *   monitor list is empty, it is filled in place.
 * - Only a generic shell-default icon is repaired (known hash or the current
 *   shell extraction for the same default launch shape); custom or cleared
 *   icons are left alone and tracking-only changes still count.
 * - The current entry is re-checked inside a single atomic AppStore
 *   transaction, so a concurrent user change wins.
 */
export async function repairLegacyDiscoveredGameIcons(): Promise<number> {
  if (activeRepair) return activeRepair
  const run = repairLegacyDiscoveredGameIconsOnce().finally(() => {
    if (activeRepair === run) activeRepair = undefined
  })
  activeRepair = run
  return run
}

async function repairLegacyDiscoveredGameIconsOnce(): Promise<number> {
  const config = await AppStore.load()
  const candidates: LegacyRepairCandidate[] = []
  const missingIdentityVBody: LegacyRepairCandidate[] = []

  for (const entry of config.apps) {
    const target = legacyIconTarget(entry)
    if (!target) continue
    const icon = entry.iconFile ? await readIconFile(entry.iconFile) : null
    const iconHash = icon ? sha256Bytes(icon) : null
    const legacyHash = LEGACY_SHELL_DEFAULT_SHA256[target.addonId]
    const legacyIcon = icon !== null &&
      (iconHash === legacyHash || await isCurrentShellDefaultIcon(target.targetPath, icon))
    const configuredRoot = target.addonId === 'identityv'
      ? await identityVGameRoot(entry.gameDirectory)
      : await verifyGameDirectory(
        'petitplanet',
        entry.gameDirectory?.trim() || dirname(target.targetPath)
      )
    const repairMonitorNames = target.addonId === 'identityv' &&
      configuredRoot !== null && entry.monitorProcessNames.length === 0

    if (target.addonId === 'identityv') {
      // A valid body with tracking and a custom/cleared icon has nothing to
      // repair. A missing monitor list is still filled without redirecting it.
      if (configuredRoot && !repairMonitorNames && !legacyIcon) continue
      const candidate: LegacyRepairCandidate = {
        id: entry.id,
        addonId: target.addonId,
        targetPath: target.targetPath,
        gameDirectory: entry.gameDirectory?.trim() || null,
        iconFile: entry.iconFile,
        iconHash,
        legacyIcon,
        configuredRoot,
        iconRoot: configuredRoot,
        trackingRoot: null,
        repairMonitorNames,
        iconBytes: null
      }
      candidates.push(candidate)
      if (!configuredRoot) missingIdentityVBody.push(candidate)
    } else {
      // Petit Planet has no separate launcher body to repair.
      if (!legacyIcon || !configuredRoot) continue
      candidates.push({
        id: entry.id,
        addonId: target.addonId,
        targetPath: target.targetPath,
        gameDirectory: entry.gameDirectory?.trim() || null,
        iconFile: entry.iconFile,
        iconHash,
        legacyIcon,
        configuredRoot,
        iconRoot: configuredRoot,
        trackingRoot: null,
        repairMonitorNames: false,
        iconBytes: null
      })
    }
  }

  if (candidates.length === 0) return 0

  if (missingIdentityVBody.length > 0) {
    try {
      // One bounded quick scan for all missing bodies, not one per app.
      const result = await scanInstalledGames({ mode: 'quick', addonId: 'identityv' })
      const byLaunchTarget = new Map<string, GameDiscoveryCandidate[]>()
      for (const candidate of result.candidates) {
        if (candidate.game !== 'identityv') continue
        const launchTarget = candidate.launch?.targetPath ?? candidate.executablePath
        if (!launchTarget) continue
        const key = normalizeGamePath(launchTarget)
        const list = byLaunchTarget.get(key) ?? []
        list.push(candidate)
        byLaunchTarget.set(key, list)
      }
      for (const candidate of missingIdentityVBody) {
        const matches = byLaunchTarget.get(normalizeGamePath(candidate.targetPath)) ?? []
        const suggestions = new Map<string, string>()
        for (const match of matches) {
          const suggestion = localAbsolutePath(match.suggestedGameDirectory)
          if (!suggestion) continue
          suggestions.set(normalizeGamePath(suggestion), suggestion)
        }
        if (suggestions.size !== 1) continue
        const suggested = [...suggestions.values()][0]
        // The idv-login install directory is never the game body.
        if (matches.some((match) =>
          normalizeGamePath(match.installDirectory) === normalizeGamePath(suggested)
        )) continue
        const verified = await identityVGameRoot(suggested)
        if (!verified) continue
        candidate.iconRoot = verified
        candidate.trackingRoot = verified
      }
    } catch (error) {
      log(`discoveredGameIcons: Identity V scan failed: ${messageOf(error)}`)
    }
  }

  const iconCache = new Map<string, Promise<Buffer | null>>()
  for (const candidate of candidates) {
    if (!candidate.legacyIcon || !candidate.iconFile || !candidate.iconHash ||
        !candidate.iconRoot) continue
    const key = `${candidate.addonId}\0${normalizeGamePath(candidate.iconRoot)}`
    let pending = iconCache.get(key)
    if (!pending) {
      pending = extractDiscoveredGameIcon(candidate.addonId, candidate.iconRoot)
      iconCache.set(key, pending)
    }
    candidate.iconBytes = await pending
  }

  const possibleChange = candidates.some((candidate) =>
    candidate.trackingRoot !== null || candidate.repairMonitorNames ||
    candidate.iconBytes !== null
  )
  if (!possibleChange) return 0

  const repaired = await AppStore.mutate(async (draft) => {
    let count = 0
    for (const candidate of candidates) {
      const entry = draft.apps.find((item) => item.id === candidate.id)
      if (!entry || entry.addonId !== candidate.addonId) continue
      const currentTarget = legacyIconTarget(entry)
      if (!currentTarget || currentTarget.addonId !== candidate.addonId ||
          normalizeGamePath(currentTarget.targetPath) !== normalizeGamePath(candidate.targetPath)) {
        continue
      }

      let changed = false
      const sameBody = normalizeGamePath(entry.gameDirectory) ===
        normalizeGamePath(candidate.gameDirectory)
      const currentConfigured = candidate.addonId === 'identityv'
        ? await identityVGameRoot(entry.gameDirectory)
        : null

      if (candidate.addonId === 'identityv') {
        if (candidate.trackingRoot) {
          // Only repair the exact state read before the scan. A body changed by
          // the user (valid or not) is their explicit choice and wins.
          if (!currentConfigured && sameBody) {
            if (normalizeGamePath(entry.gameDirectory) !== normalizeGamePath(candidate.trackingRoot)) {
              entry.gameDirectory = candidate.trackingRoot
              changed = true
            }
            if (entry.monitorProcessNames.length === 0) {
              entry.monitorProcessNames = [IDV_MONITOR_PROCESS]
              changed = true
            }
          }
        } else if (candidate.repairMonitorNames && currentConfigured && sameBody &&
            entry.monitorProcessNames.length === 0) {
          entry.monitorProcessNames = [IDV_MONITOR_PROCESS]
          changed = true
        }
      }

      if (candidate.legacyIcon && candidate.iconBytes && candidate.iconFile &&
          candidate.iconHash && entry.iconFile === candidate.iconFile) {
        const current = await readIconFile(candidate.iconFile)
        if (current && sha256Bytes(current) === candidate.iconHash) {
          const root = candidate.addonId === 'identityv'
            ? await identityVGameRoot(entry.gameDirectory)
            : await verifyGameDirectory(
              'petitplanet',
              entry.gameDirectory?.trim() || dirname(candidate.targetPath)
            )
          if (root && candidate.iconRoot &&
              normalizeGamePath(root) === normalizeGamePath(candidate.iconRoot)) {
            entry.iconFile = await IconStore.savePng(candidate.iconBytes)
            changed = true
          }
        }
      }

      if (changed) {
        entry.updatedAt = new Date().toISOString()
        count++
      }
    }
    return count
  })

  if (repaired > 0) {
    log(`discoveredGameIcons: repaired ${repaired} legacy auto-imported game entr${repaired === 1 ? 'y' : 'ies'}`)
  }
  return repaired
}
