import { describe, expect, it } from 'vitest'
import {
  GAME_REGISTRY_SERIALIZATION,
  HYP_REGISTRY_ENUMERATION,
  parseGameRegistryCandidates,
  type RegistryGameCandidate
} from '../src/main/services/gameRegistry'
import { psQuote, runPowerShell } from '../src/main/services/powershell'

const windows = process.platform === 'win32'
const HKCU = 'HKCU:\\Software\\miHoYo\\HYP'
const HKLM = 'HKLM:\\SOFTWARE\\miHoYo\\HYP'

interface FakeHypRow {
  /** Fixed root the production enumeration queries. */
  root: string
  /** Key path below the root, using `\` separators. */
  key: string
  /** Omit to simulate a key without `GameInstallPath`. */
  path?: string
  /** Omit to simulate a key without `GameBiz`; null is an explicit null value. */
  gameBiz?: string | null
}

function registryName(root: string, key: string): string {
  const native = root.replace(/^HKCU:/, 'HKEY_CURRENT_USER').replace(/^HKLM:/, 'HKEY_LOCAL_MACHINE')
  return `${native}\\${key}`
}

function sorted(rows: readonly RegistryGameCandidate[]): RegistryGameCandidate[] {
  return [...rows].sort((a, b) => `${a.game}\0${a.path}`.localeCompare(`${b.game}\0${b.path}`))
}

/**
 * Runs the exported production HYP enumeration against a fixed, in-memory
 * registry shape. The cmdlets are replaced before the fragment runs, so no
 * registry key, game directory or user file is read and nothing is written.
 */
async function enumerateHyp(rows: readonly FakeHypRow[]): Promise<RegistryGameCandidate[]> {
  const keysByRoot = new Map<string, { name: string; psPath: string }[]>()
  const values: { psPath: string; path?: string; gameBiz?: string | null }[] = []

  for (const [index, row] of rows.entries()) {
    const psPath = `test:${index + 1}`
    const keys = keysByRoot.get(row.root) ?? []
    keys.push({ name: registryName(row.root, row.key), psPath })
    keysByRoot.set(row.root, keys)
    values.push({ psPath, path: row.path, gameBiz: row.gameBiz })
  }

  const keyEntries = [...keysByRoot.entries()]
    .map(([root, keys]) => {
      const objects = keys
        .map((key) => `[pscustomobject]@{ Name = ${psQuote(key.name)}; PSPath = ${psQuote(key.psPath)} }`)
        .join(', ')
      return `${psQuote(root)} = @(${objects})`
    })
    .join('\n')
  const valueEntries = values
    .map(({ psPath, path, gameBiz }) => {
      const properties: string[] = []
      if (path !== undefined) properties.push(`GameInstallPath = ${psQuote(path)}`)
      if (gameBiz !== undefined) {
        properties.push(`GameBiz = ${gameBiz === null ? '$null' : psQuote(gameBiz)}`)
      }
      return `${psQuote(psPath)} = [pscustomobject]@{ ${properties.join('; ')} }`
    })
    .join('\n')

  const output = await runPowerShell(
    `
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
$hypTestKeys = @{
${keyEntries}
}
$hypTestValues = @{
${valueEntries}
}
function Get-ChildItem {
  [CmdletBinding()]
  param([string]$LiteralPath, [switch]$Recurse)
  if ($hypTestKeys.ContainsKey($LiteralPath)) { return $hypTestKeys[$LiteralPath] }
  return @()
}
function Get-ItemProperty {
  [CmdletBinding()]
  param([string]$LiteralPath)
  if ($hypTestValues.ContainsKey($LiteralPath)) { return $hypTestValues[$LiteralPath] }
  return $null
}
${HYP_REGISTRY_ENUMERATION}
${GAME_REGISTRY_SERIALIZATION}
`,
    { timeout: 20_000, maxBuffer: 1024 * 1024 }
  )
  return parseGameRegistryCandidates(output)
}

describe.skipIf(!windows)('HoYoPlay registry discovery', () => {
  it('reads the four official CN biz installs below HYP 1_1', async () => {
    const rows = await enumerateHyp([
      { root: HKCU, key: '1_1\\hk4e_cn', path: 'C:\\Games\\原神', gameBiz: 'hk4e_cn' },
      { root: HKCU, key: '1_1\\hkrpg_cn', path: 'D:\\Games\\崩坏：星穹铁道', gameBiz: 'hkrpg_cn' },
      { root: HKCU, key: '1_1\\nap_cn', path: 'E:\\Games\\绝区零', gameBiz: 'nap_cn' },
      { root: HKCU, key: '1_1\\hyg_cn', path: 'F:\\Games\\星布谷地', gameBiz: 'hyg_cn' }
    ])

    expect(sorted(rows)).toEqual(
      sorted([
        { game: 'genshin', path: 'C:\\Games\\原神' },
        { game: 'starrail', path: 'D:\\Games\\崩坏：星穹铁道' },
        { game: 'zzz', path: 'E:\\Games\\绝区零' },
        { game: 'petitplanet', path: 'F:\\Games\\星布谷地' }
      ])
    )
  })

  it('keeps Petit Planet 1_0/1_1 and exact nested ids without GameBiz', async () => {
    const rows = await enumerateHyp([
      { root: HKCU, key: '1_0\\hyg_cn', path: 'C:\\Games\\星布谷地 1_0' },
      { root: HKCU, key: '1_1\\hyg_cn', path: 'C:\\Games\\星布谷地 1_1' },
      {
        root: HKCU,
        key: 'standalone\\1_0\\hyg_cn\\ERYDdvf0w8\\hyg_cn',
        path: 'C:\\Games\\星布谷地 nested'
      },
      {
        root: HKLM,
        key: 'standalone\\1_1\\hyg_cn\\ERYDdvf0w8',
        path: 'D:\\Games\\星布谷地 exact id'
      },
      {
        root: HKCU,
        key: 'standalone\\1_0\\ERYDdvf0w8',
        path: 'C:\\Games\\星布谷地 id only'
      }
    ])

    expect(sorted(rows)).toEqual(
      sorted([
        { game: 'petitplanet', path: 'C:\\Games\\星布谷地 1_0' },
        { game: 'petitplanet', path: 'C:\\Games\\星布谷地 1_1' },
        { game: 'petitplanet', path: 'C:\\Games\\星布谷地 nested' },
        { game: 'petitplanet', path: 'D:\\Games\\星布谷地 exact id' },
        { game: 'petitplanet', path: 'C:\\Games\\星布谷地 id only' }
      ])
    )
  })

  it('accepts an exact official key when GameBiz is not present', async () => {
    const rows = await enumerateHyp([{ root: HKCU, key: '1_1\\nap_cn', path: 'C:\\Games\\绝区零' }])

    expect(rows).toEqual([{ game: 'zzz', path: 'C:\\Games\\绝区零' }])
  })

  it('rejects overseas, similar and conflicting entries', async () => {
    const rows = await enumerateHyp([
      { root: HKCU, key: '1_1\\hk4e_global', path: 'C:\\Games\\overseas 1', gameBiz: 'hk4e_global' },
      { root: HKCU, key: '1_1\\hkrpg_global', path: 'C:\\Games\\overseas 2', gameBiz: 'hkrpg_global' },
      { root: HKCU, key: '1_1\\nap_global', path: 'C:\\Games\\overseas 3', gameBiz: 'nap_global' },
      { root: HKCU, key: '1_1\\hyg_global', path: 'C:\\Games\\overseas 4', gameBiz: 'hyg_global' },
      { root: HKCU, key: '1_1\\hk4e_cn', path: 'C:\\Games\\conflict 1', gameBiz: 'hk4e_global' },
      { root: HKCU, key: '1_1\\hkrpg_cn', path: 'C:\\Games\\conflict 2', gameBiz: 'hk4e_cn' },
      { root: HKCU, key: '1_1\\hk4e_global\\hk4e_cn', path: 'C:\\Games\\conflict 3', gameBiz: 'hk4e_cn' },
      { root: HKCU, key: '1_1\\hk4e_cn\\hkrpg_cn', path: 'C:\\Games\\conflict 4', gameBiz: 'hk4e_cn' },
      { root: HKCU, key: '1_1\\nap_cn2', path: 'C:\\Games\\similar 1' },
      { root: HKCU, key: '1_1\\xhk4e_cn', path: 'C:\\Games\\similar 2' },
      { root: HKCU, key: '1_1\\hyg_cn', path: 'C:\\Games\\similar 3', gameBiz: 'hyg_cn_global' },
      { root: HKCU, key: '1_1\\ERYDdvf0w8x', path: 'C:\\Games\\similar 4' },
      { root: HKCU, key: '1_1\\hk4e_cn', gameBiz: 'hk4e_cn' }
    ])

    expect(rows).toEqual([])
  })
})
