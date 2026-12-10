import { win32 } from 'node:path'
import type { AddonId } from '@shared/types'
import { ADDON_IDS } from '../addons/registry'
import { runPowerShell } from './powershell'

/** Registered official launchers. Only values this code understands are accepted. */
export type RegistryLauncherKind = 'hypergryph'

/** A path string read from the local registry. It is data, never a command. */
export interface RegistryGameCandidate {
  game: AddonId
  path: string
  /**
   * Set only for the exact official Hypergryph launcher uninstall entry
   * (`DisplayName=鹰角启动器`). The path is then the launcher root, not a game
   * install; discovery must still find `Launcher.exe` and the verified game
   * files before using it.
   */
  launcher?: RegistryLauncherKind
}

const GAME_IDS = new Set<AddonId>(ADDON_IDS)

/**
 * Tail of the fixed registry script. It is exported so the Windows regression
 * can execute the exact production serialization with in-memory rows.
 *
 * Windows PowerShell 5.1 throws `ArgumentException: Argument types do not
 * match` for `@($rows)` when `$rows` is a `List[object]` of `PSCustomObject`s.
 * With `$ErrorActionPreference = 'SilentlyContinue'` that turned every scan
 * into `[]`, so installed games were never offered. `List.ToArray()` is the
 * list's own conversion; wrapping that plain array keeps zero, one and many
 * rows a strict JSON array. `-InputObject` must receive the array directly so
 * a single row is not unwrapped.
 */
export const GAME_REGISTRY_SERIALIZATION = String.raw`
$result = @($rows.ToArray())
if ($result.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $result -Compress -Depth 4 }
`

/**
 * HoYoPlay enumeration used by the fixed query below and exported so the
 * Windows regression can run the exact production matching against trusted,
 * in-memory key/value rows instead of the user's registry. It only reads
 * `GameInstallPath` and the optional `GameBiz`; key names are never emitted.
 *
 * The four official mainland-China biz ids are matched as whole path segments
 * and only when their `GameBiz` (if present) resolves to the same game. The
 * older Petit Planet exact-id layout (`ERYDdvf0w8`, including nested below
 * `hyg_cn`) stays accepted without `GameBiz`. Overseas, similar-looking and
 * conflicting ids are ignored rather than mapped to a local game.
 */
export const HYP_REGISTRY_ENUMERATION = String.raw`
$hypRoots = @(
  'HKCU:\Software\miHoYo\HYP',
  'HKCU:\Software\WOW6432Node\miHoYo\HYP',
  'HKLM:\SOFTWARE\miHoYo\HYP',
  'HKLM:\SOFTWARE\WOW6432Node\miHoYo\HYP'
)
$hypGames = @{
  'hk4e_cn' = 'genshin'
  'hkrpg_cn' = 'starrail'
  'nap_cn' = 'zzz'
  'hyg_cn' = 'petitplanet'
}
$hypPetitPlanetIds = @('ERYDdvf0w8')
$hypGameTokens = @('hk4e_', 'hkrpg_', 'nap_', 'hyg_')
foreach ($root in $hypRoots) {
  foreach ($key in @(Get-ChildItem -LiteralPath $root -Recurse -ErrorAction SilentlyContinue)) {
    $segments = @($key.Name -split '\\')
    $game = $null
    $conflict = $false
    foreach ($segment in $segments) {
      $matched = $null
      if ($hypGames.ContainsKey($segment)) {
        $matched = $hypGames[$segment]
      } else {
        foreach ($token in $hypGameTokens) {
          if ($segment.IndexOf($token, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $conflict = $true
          }
        }
        $exactId = $false
        foreach ($id in $hypPetitPlanetIds) {
          if ($segment.Equals($id, [System.StringComparison]::OrdinalIgnoreCase)) {
            $exactId = $true
          } elseif ($segment.IndexOf($id, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $conflict = $true
          }
        }
        if ($exactId) { $matched = 'petitplanet' }
      }
      if ($null -ne $matched) {
        if ($null -eq $game) {
          $game = $matched
        } elseif ($game -ne $matched) {
          $conflict = $true
        }
      }
    }
    if ($conflict -or $null -eq $game) { continue }
    $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
    if ($null -eq $item) { continue }
    $bizProperty = $item.PSObject.Properties['GameBiz']
    if ($null -ne $bizProperty -and $null -ne $bizProperty.Value) {
      if ($bizProperty.Value -isnot [string]) { continue }
      $gameBiz = $bizProperty.Value.Trim()
      if ($gameBiz.Length -gt 0) {
        if (-not $hypGames.ContainsKey($gameBiz)) { continue }
        if ($hypGames[$gameBiz] -ne $game) { continue }
      }
    }
    $property = $item.PSObject.Properties['GameInstallPath']
    if ($null -ne $property) { Add-Row $game $property.Value }
  }
}
`

/**
 * Fixed, read-only registry query. It reads the known game path fields and
 * matched uninstall entries' InstallLocation and DisplayIcon. Values are emitted as JSON and treated purely as
 * candidate directory strings — they are never passed to a shell,
 * `Start-Process` or `Invoke-Expression`.
 *
 * HoYoPlay keys are enumerated only below the known `miHoYo\HYP` roots.
 * Only the four official CN biz ids are accepted by exact path segment, with
 * an optional matching `GameBiz`; the older Petit Planet exact id remains a
 * compatibility alias. Other HoYo titles, overseas ids and unrelated software
 * are ignored.
 *
 * The exact uninstall entry `DisplayName=鹰角启动器` is emitted as an
 * Endfield launcher-root row. It is not a game install: discovery verifies the
 * known Endfield files separately and never infers a game from the launcher.
 *
 * Identity V's idv-login installer deliberately creates no uninstall key, so
 * its launcher is found from `install_root.flag`/the fixed installer roots
 * instead. Any uninstall entry named `第五人格`/`Identity V` is treated only as
 * a candidate game root and must still pass the `dwrg.exe` + idv-login marker
 * verification in the discovery service. Exact FeverGames install metadata is
 * read separately for the same reason.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$rows = New-Object System.Collections.Generic.List[object]
function Add-Row([string]$game, $path) {
  if ($path -is [string]) {
    $value = $path.Trim()
    if ($value.Length -gt 0) {
      $rows.Add([pscustomobject]@{ game = $game; path = $value })
    }
  }
}
$direct = @{
  'miHoYo\Genshin Impact' = 'genshin'
  'miHoYo\原神' = 'genshin'
  'miHoYo\Star Rail' = 'starrail'
  'miHoYo\崩坏：星穹铁道' = 'starrail'
  'miHoYo\ZenlessZoneZero' = 'zzz'
  'miHoYo\绝区零' = 'zzz'
  'Hypergryph\Arknights' = 'arknights'
  'Hypergryph\明日方舟' = 'arknights'
  'Hypergryph\Endfield' = 'endfield'
  'Hypergryph\明日方舟：终末地' = 'endfield'
  'PerfectWorld\NTE' = 'nte'
}
$softwareRoots = @('HKCU:\Software', 'HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\Software\WOW6432Node')
foreach ($root in $softwareRoots) {
  foreach ($subkey in $direct.Keys) {
    $path = Get-ItemPropertyValue -LiteralPath "$root\$subkey" -Name InstallPath -ErrorAction SilentlyContinue
    Add-Row $direct[$subkey] $path
  }
}
`

const UNINSTALL_ROOTS = String.raw`
$roots = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
)
`

/** Only the host sees these records. Packages never receive a registry key, value or command. */
export async function readGameInstallLocations(names: string[], signal?: AbortSignal): Promise<{name: string; directory: string}[]> {
  if (!names.length) return []
  const result = await runPowerShell(UNINSTALL_ROOTS + String.raw`
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $requestedNames = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
    foreach ($name in $requestedNames) { [void]$names.Add($name) }
    $records = @(foreach ($root in $roots) {
      foreach ($key in @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
        try {
          $name = $key.GetValue('DisplayName')
          if ($name -isnot [string] -or -not $names.Contains($name.Trim())) { continue }
          $dir = $key.GetValue('InstallLocation')
          if ($dir -is [string] -and $dir) {
            [pscustomobject]@{name = $name; directory = $dir}
          }
        } catch { continue } finally { $key.Dispose() }
      }
    })
    ConvertTo-Json -InputObject $records -Compress
  `, {systemOnly: true, timeout: 20_000, maxBuffer: 2 * 1024 * 1024, signal, input: JSON.stringify([...new Set(names)])})
  const rows: unknown = JSON.parse(result)
  if (!Array.isArray(rows)) throw Error('无法读取本机游戏安装记录')
  return rows.filter(row => row && typeof row.name === 'string' && typeof row.directory === 'string')
}

/** Enumerate Windows' installed-program records once, opening path values only for matching names. */
export const UNINSTALL_REGISTRY_ENUMERATION = String.raw`
$names = @{
  '原神' = 'genshin'
  'Genshin Impact' = 'genshin'
  '崩坏：星穹铁道' = 'starrail'
  '崩坏:星穹铁道' = 'starrail'
  'Star Rail' = 'starrail'
  'Honkai: Star Rail' = 'starrail'
  '绝区零' = 'zzz'
  'ZenlessZoneZero' = 'zzz'
  'Zenless Zone Zero' = 'zzz'
  '明日方舟' = 'arknights'
  'Arknights' = 'arknights'
  '星布谷地' = 'petitplanet'
  '明日方舟：终末地' = 'endfield'
  '明日方舟:终末地' = 'endfield'
  'Arknights: Endfield' = 'endfield'
  'Endfield' = 'endfield'
  '异环' = 'nte'
  'Neverness to Everness' = 'nte'
  'NevernessToEverness' = 'nte'
  'NTE' = 'nte'
  # Identity V rows are game-root hints only. They are accepted only when
  # discovery re-verifies dwrg.exe and the idv-login installation marker;
  # idv-login itself has no uninstall registry key.
  '第五人格' = 'identityv'
  'Identity V' = 'identityv'
  'IdentityV' = 'identityv'
}
# The official launcher is a separate uninstall entry. Keep it on its own row:
# its InstallLocation is a launcher root, never evidence that Endfield (or any
# other game) is installed there. Discovery verifies the exact game files.
$officialLaunchers = @{
  '鹰角启动器' = 'hypergryph'
}
${UNINSTALL_ROOTS}
foreach ($root in $roots) {
  foreach ($key in @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
    try {
      $display = ([string]$key.GetValue('DisplayName')).Trim()
      $launcher = $officialLaunchers[$display]
      $game = $names[$display]
      if ($null -eq $launcher -and $null -eq $game) { continue }
      $entry = @{ game = $game; path = $key.GetValue('InstallLocation'); displayIcon = $key.GetValue('DisplayIcon') }
      if ($null -ne $launcher) { $entry.game = 'endfield'; $entry.launcher = $launcher }
      $rows.Add([pscustomobject]$entry)
    } catch {
      # An individual key can disappear or become unreadable during enumeration.
      continue
    } finally {
      $key.Dispose()
    }
  }
}
`

/**
 * Exact game-install metadata written by the public FeverGames installer and
 * read by idv-login v6.3.4-stable (`_read_fever_games_registry`). Only the
 * Identity V process name is accepted, and the installation root is still
 * re-verified by discovery (`dwrg.exe` + `.idv-login-installation.json`).
 *
 * This is a fixed, bounded key list; no other registry keys or game paths are
 * read. The public project records this location for imported Fever installs:
 * https://github.com/KKeygen/idv-login/blob/v6.3.4-stable/src/gamemgr.py
 */
export const FEVER_REGISTRY_ENUMERATION = String.raw`
$feverRoot = 'HKCU:\Software\FeverGames\FeverGamesInstaller\game'
foreach ($key in @(Get-ChildItem -LiteralPath $feverRoot -ErrorAction SilentlyContinue)) {
  try {
    $process = ([string]$key.GetValue('RunningProcessName')).Trim()
    if ($process -ine 'dwrg.exe') { continue }
    $install = $key.GetValue('LastInstallPath')
    Add-Row 'identityv' $install
  } catch {
    # A key can disappear or become unreadable during enumeration.
    continue
  } finally {
    $key.Dispose()
  }
}
`

/** DisplayIcon is a local file and optional signed resource index, never a command line. */
function registryIconDirectory(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32_767 || value.includes('\0')) return
  const match = /^(?:"([^"]+)"|([^"]+?))(?:\s*,\s*-?\d+)?$/.exec(value.trim())
  const file = (match?.[1] ?? match?.[2])?.trim()
  if (!file || !/^[a-z]:[\\/]/i.test(file) || !/\.(?:exe|ico|dll)$/i.test(file) || /[:<>"|?*]/.test(file.slice(2))) return
  return win32.dirname(file)
}

/** Parse registry output defensively; malformed rows are ignored as data. */
export function parseGameRegistryCandidates(raw: string): RegistryGameCandidate[] {
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return []
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('本机游戏登记信息格式无效')
  }
  const rows = Array.isArray(value) ? value : [value]
  const result: RegistryGameCandidate[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const { game, path, launcher, displayIcon } = row as Record<string, unknown>
    if (typeof game !== 'string' || !GAME_IDS.has(game as AddonId)) continue
    // A launcher row is only meaningful for the Endfield/Hypergryph pair. An
    // unknown role is rejected instead of downgrading it to a game path.
    if (launcher !== undefined && (launcher !== 'hypergryph' || game !== 'endfield')) continue
    const kind = launcher === 'hypergryph' ? launcher : undefined
    for (const candidate of [typeof path === 'string' ? path.trim() : '', registryIconDirectory(displayIcon)]) {
      if (!candidate || candidate.length > 32_767 || candidate.includes('\0')) continue
      const key = `${game}\0${kind ?? 'game'}\0${win32.normalize(candidate).toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      const parsed: RegistryGameCandidate = { game: game as AddonId, path: candidate }
      if (kind) parsed.launcher = kind
      result.push(parsed)
    }
  }
  return result
}

/** Read registry candidates. The caller decides how failures are surfaced. */
export async function readGameRegistryCandidates(): Promise<RegistryGameCandidate[]> {
  try {
    const script = SCRIPT + HYP_REGISTRY_ENUMERATION + UNINSTALL_REGISTRY_ENUMERATION +
      FEVER_REGISTRY_ENUMERATION + GAME_REGISTRY_SERIALIZATION
    const output = await runPowerShell(script, { systemOnly: true, timeout: 20_000, maxBuffer: 2 * 1024 * 1024 })
    return parseGameRegistryCandidates(output)
  } catch (error) {
    if (error instanceof Error && error.message === '本机游戏登记信息格式无效') throw error
    throw new Error('无法读取本机游戏登记')
  }
}
