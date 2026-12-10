import { describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hudLensGeometry } from '../src/shared/hudOptics'
import type { RefractionFacet } from '../src/shared/themePack'

// The native helper consumes the generic facet contract, not a particular
// shipped skin. Twelve disjoint triangles tile the HUD, so every magnifier
// surface has a visible area of its own, and each carries a distinct 2-5px
// displacement that a 4px checkerboard can measure. Sharing one triangle (the
// retired skin's geometry) left most surfaces fully covered, where PrintWindow
// cannot prove which source a pixel came from.
const columns = 3
const rows = 2
const facetOffsets: [number, number][] = [
  [4, 0], [0, 4], [-4, 0], [0, -4],
  [3, 2], [-3, 2], [3, -2], [-3, -2],
  [5, 1], [-5, -1], [1, 5], [-1, -5]
]
const syntheticFacets: RefractionFacet[] = []
for (let row = 0; row < rows; row++) {
  for (let column = 0; column < columns; column++) {
    const x0 = column / columns
    const x1 = (column + 1) / columns
    const y0 = row / rows
    const y1 = (row + 1) / rows
    const index = syntheticFacets.length
    syntheticFacets.push(
      {
        points: [[x0, y0], [x1, y0], [x0, y1]] as [number, number][],
        offset: facetOffsets[index]
      },
      {
        points: [[x1, y0], [x1, y1], [x0, y1]] as [number, number][],
        offset: facetOffsets[index + 1]
      }
    )
  }
}

function facetArea(values: number[]): number {
  const [ax, ay, bx, by, cx, cy] = values.slice(2)
  return Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2
}

const helper = join(process.cwd(), 'out', 'native', 'KevinHud.exe')
const source = join(process.cwd(), 'scripts', 'kevin-hud', 'KevinHud.cs')

/**
 * Run one fixture process with a host-side ceiling above the fixture's own
 * 30s watchdog, and surface its progress on failure instead of an opaque
 * `spawnSync ... ETIMEDOUT`.
 */
function runFixture(fixture: string, label: string, args: string[] = []): string {
  try {
    return execFileSync(fixture, args, {
      encoding: 'utf8', windowsHide: true, timeout: 45_000, maxBuffer: 4 * 1024 * 1024
    })
  } catch (error) {
    const failure = error as {
      status?: number | null
      signal?: string | null
      stdout?: string | Buffer
      stderr?: string | Buffer
    }
    const stdout = String(failure.stdout ?? '').trim()
    const stderr = String(failure.stderr ?? '').trim()
    const outcome = failure.signal ?? `exit ${failure.status}`
    throw new Error(`HUD fixture ${label} failed (${outcome})${stderr ? `\n${stderr}` : ''}${stdout ? `\n${stdout}` : ''}`, {
      cause: error
    })
  }
}

it.skipIf(process.platform !== 'win32')('rejects an invalid target in the separately packaged optical helper', () => {
  const lens = join(process.cwd(), 'out', 'native', 'KevinHudLens.exe')
  const result = spawnSync(lens, ['--lens', '0', String(process.pid), '255', ''], {windowsHide: true, timeout: 5000})
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(2)
})
const available = (() => {
  if (process.platform !== 'win32' || !existsSync(helper) || !existsSync(source)) return false
  try {
    return statSync(helper).mtimeMs >= statSync(source).mtimeMs
  } catch {
    return false
  }
})()

/**
 * The native helper's Present-selection self test uses only synthetic counter
 * sequences. It never starts ETW, opens a process, or requires elevation, so
 * it verifies the selected PID/rate independently of a running game.
 */
describe.skipIf(!available)('Kevin HUD native Present selection', () => {
  it('excludes its own windows and tracks a checkerboard fixture on a private desktop', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kevin-lens-test-'))
    try {
      const fixture = join(dir, 'fixture.exe')
      const compiler = join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
      execFileSync(compiler, ['/nologo', '/platform:x64', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
        '/out:' + fixture, join(process.cwd(), 'tests/fixtures/hud-lens-private.cs'),
        join(process.cwd(), 'scripts/kevin-hud/HudLens.cs')], {windowsHide:true, timeout:30000})
      const result = runFixture(fixture, 'moving source')
      expect(result).toContain('moving source verified')
      console.info(result.trim())
      const geometry = hudLensGeometry(syntheticFacets)
      const faces = geometry.split(';').map((face) => face.split(',').map(Number))
      expect(faces).toHaveLength(12)
      expect(new Set(faces.map((values) => `${values[0]},${values[1]}`)).size).toBe(12)
      for (const values of faces) {
        expect(values).toHaveLength(8)
        expect(Math.abs(values[0]) + Math.abs(values[1])).toBeGreaterThanOrEqual(2)
        expect(facetArea(values)).toBeGreaterThan(0)
      }
      expect(faces.reduce((sum, values) => sum + facetArea(values), 0)).toBeCloseTo(1, 3)
      const output = runFixture(fixture, '12-plane profile', [geometry])
      expect(output).toContain('12 actual optical planes')
      expect(output).toMatch(/\d+ shifted \/ \d+ unshifted discriminating pixels/)
      console.info(output.trim())
    } finally { rmSync(dir, {recursive:true, force:true}) }
  }, 90000)
  it('follows the Present-producing verified PID without double counting', () => {
    const output = execFileSync(helper, ['--selftest'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10_000
    })
    const line = output.trim().split(/\r?\n/).at(-1) ?? ''
    expect(JSON.parse(line)).toMatchObject({
      ok: true,
      selftest: 'present-selection',
      failures: 0
    })
  })
})
