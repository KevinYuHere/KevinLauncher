import { describe, expect, it } from 'vitest'
import {
  FEVER_REGISTRY_ENUMERATION,
  GAME_REGISTRY_SERIALIZATION,
  UNINSTALL_REGISTRY_ENUMERATION,
  parseGameRegistryCandidates,
  type RegistryGameCandidate
} from '../src/main/services/gameRegistry'
import { psQuote, runPowerShell } from '../src/main/services/powershell'

const windows = process.platform === 'win32'

/**
 * Execute the exact serialization fragment used by the production registry
 * script in the Windows PowerShell 5.1 host the launcher uses. Rows are built
 * in memory only; no registry key, game directory or user file is read.
 */
async function serializeInMemory(rows: readonly RegistryGameCandidate[]): Promise<string> {
  const additions = rows
    .map(({ game, path }) => `$rows.Add([pscustomobject]@{ game = ${psQuote(game)}; path = ${psQuote(path)} })`)
    .join('\n')
  return runPowerShell(
    `
$ErrorActionPreference = 'SilentlyContinue'
$rows = New-Object System.Collections.Generic.List[object]
${additions}
${GAME_REGISTRY_SERIALIZATION}
`,
    { timeout: 20_000, maxBuffer: 1024 * 1024 }
  )
}

/** JSON.parse plus the strict array-shape assertion the bug used to violate. */
function parseStrictJsonArray(output: string): unknown {
  const parsed: unknown = JSON.parse(output)
  expect(Array.isArray(parsed)).toBe(true)
  return parsed
}

describe.skipIf(!windows)('game registry PowerShell serialization', () => {
  it('reads matched installed-program locations and icon paths from both hives and software branches', async () => {
    const output = await runPowerShell(String.raw`
$rows = New-Object System.Collections.Generic.List[object]
function Get-ChildItem {
  [CmdletBinding()] param([string]$LiteralPath)
  $entry = switch -Regex ($LiteralPath) {
    '^HKCU:.*WOW6432Node' { @{DisplayName='原神'; DisplayIcon='"D:\自定义 库\GenshinImpact.exe",-12'}; break }
    '^HKCU:' { @{DisplayName='鹰角启动器'; DisplayIcon='C:\官方启动器\Launcher.exe,0'}; break }
    '^HKLM:.*WOW6432Node' { @{DisplayName='明日方舟'; InstallLocation='D:\鹰角\方舟'}; break }
    '^HKLM:' { @{DisplayName='无关软件'; InstallLocation='C:\Private'}; break }
  }
  $key = [pscustomobject]@{ Values=$entry }
  $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value {
    param($name)
    if ($this.Values.DisplayName -eq '无关软件' -and $name -ne 'DisplayName') { $script:badRead = $true }
    $this.Values[$name]
  }
  $key | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}
  $key
}
${UNINSTALL_REGISTRY_ENUMERATION}
if ($badRead) { throw 'Read unrelated software paths' }
${GAME_REGISTRY_SERIALIZATION}
`, { timeout: 20_000 })
    expect(parseGameRegistryCandidates(output)).toEqual([
      { game: 'arknights', path: 'D:\\鹰角\\方舟' },
      { game: 'endfield', path: 'C:\\官方启动器', launcher: 'hypergryph' },
      { game: 'genshin', path: 'D:\\自定义 库' }
    ])
  })
  it('reads only exact FeverGames dwrg.exe install roots for Identity V', async () => {
    const output = await runPowerShell(String.raw`
$ErrorActionPreference = 'Stop'
$rows = New-Object System.Collections.Generic.List[object]
function Add-Row([string]$game, $path) {
  if ($path -is [string]) {
    $value = $path.Trim()
    if ($value.Length -gt 0) {
      $rows.Add([pscustomobject]@{ game = $game; path = $value })
    }
  }
}
$keys = @(
  [pscustomobject]@{ Values = @{ RunningProcessName = 'dwrg.exe'; LastInstallPath = 'D:\dwrg' } },
  [pscustomobject]@{ Values = @{ RunningProcessName = 'dwrg_repair.exe'; LastInstallPath = 'D:\repair' } },
  [pscustomobject]@{ Values = @{ RunningProcessName = 'DWIN.EXE'; LastInstallPath = 'D:\not-idv' } },
  [pscustomobject]@{ Values = @{ RunningProcessName = 'dwrg.exe'; LastInstallPath = 'E:\第五人格' } }
)
foreach ($key in $keys) {
  $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value {
    param($name)
    $this.Values[$name]
  }
  $key | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}
}
function Get-ChildItem {
  [CmdletBinding()]
  param([string]$LiteralPath)
  if ($LiteralPath -eq 'HKCU:\Software\FeverGames\FeverGamesInstaller\game') { return $keys }
  return @()
}
${FEVER_REGISTRY_ENUMERATION}
${GAME_REGISTRY_SERIALIZATION}
`, { timeout: 20_000 })
    expect(parseGameRegistryCandidates(output)).toEqual([
      { game: 'identityv', path: 'D:\\dwrg' },
      { game: 'identityv', path: 'E:\\第五人格' }
    ])
  })
  it('runs in Windows PowerShell 5.1', async () => {
    // runPowerShell resolves System32\WindowsPowerShell\v1.0\powershell.exe.
    // The regression is only meaningful on the 5.1 host that had the bug.
    const version = await runPowerShell('$PSVersionTable.PSVersion.Major')
    expect(version.trim()).toBe('5')
  })

  it('serializes zero in-memory rows as a strict JSON array', async () => {
    const output = await serializeInMemory([])
    expect(output.trim()).toBe('[]')
    expect(parseStrictJsonArray(output)).toEqual([])
    expect(parseGameRegistryCandidates(output)).toEqual([])
  })

  it('keeps a single Chinese row inside a JSON array', async () => {
    const rows: RegistryGameCandidate[] = [
      { game: 'petitplanet', path: 'C:\\Games\\星布谷地' }
    ]
    const output = await serializeInMemory(rows)
    // PS 5.1 used to turn @($rows) into [] for this shape; a bare object would
    // also be wrong. Assert the real emitted text and the production parser.
    expect(output.trim().startsWith('[')).toBe(true)
    expect(parseStrictJsonArray(output)).toEqual(rows)
    expect(parseGameRegistryCandidates(output)).toEqual(rows)
  })

  it('serializes multiple Chinese rows in order as a JSON array', async () => {
    const rows: RegistryGameCandidate[] = [
      { game: 'petitplanet', path: 'C:\\Games\\星布谷地' },
      { game: 'endfield', path: 'D:\\Games\\明日方舟：终末地\\Endfield Game' },
      { game: 'nte', path: 'E:\\Games\\异环' }
    ]
    const output = await serializeInMemory(rows)
    expect(parseStrictJsonArray(output)).toEqual(rows)
    expect(parseGameRegistryCandidates(output)).toEqual(rows)
  })
})
