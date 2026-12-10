import { afterAll, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { zipSync } from 'fflate'
import { DEFAULT_KEVIN_HUD } from '../src/shared/kevinHud'
import { HudEditSession } from '../src/renderer/src/hudEditSession'
import { coalescedSave } from '../src/main/services/coalescedSave'
import { DEFAULT_PARALLAX, isWallpaperDepth, parallaxBleed } from '../src/shared/parallax'
import { readThemeArchive } from '../src/main/services/settingsBackupArchive'
import { compileTheme } from '../src/main/services/themePackage'
import { EMPTY_THEME_CHOICE } from '../src/shared/themePack'
import { updateHudTheme, themedHudFrame } from '../src/main/services/themeHudSkin'
import type { KevinHudFrame } from '../src/shared/kevinHud'
import { applyThemeChoiceEdit, validateChoice } from '../src/shared/themeChoice'
import { scopedThemeCss, checkThemeShader } from '../src/main/services/themeSanitize'
vi.mock('electron', () => ({ app: { getPath: () => '', getVersion: () => '3.0.0' } }))

// An independently authored third-party package. It is intentionally minimal,
// but it is a real archive with the same generic renderer, HUD, ambience,
// material and transition slots that shipped packages use.
const fixtureRoot = resolve('tests/fixtures/theme-runtime')
let fixtureArchive: string | undefined
async function runtimeArchive() {
  if (!fixtureArchive) {
    const dir = await mkdtemp(join(tmpdir(), 'kl-theme-runtime-'))
    const files = new Map<string, Buffer>()
    async function walk(prefix = '') {
      for (const entry of await readdir(join(fixtureRoot, prefix), { withFileTypes: true })) {
        const name = prefix ? prefix + '/' + entry.name : entry.name
        if (entry.isDirectory()) await walk(name)
        else files.set(name, await readFile(join(fixtureRoot, name)))
      }
    }
    await walk()
    fixtureArchive = join(dir, 'tests.runtime.kltheme')
    await writeFile(fixtureArchive, zipSync(Object.fromEntries(files)))
  }
  return readThemeArchive(fixtureArchive)
}
afterAll(async () => {
  if (fixtureArchive) await rm(dirname(fixtureArchive), { recursive: true, force: true })
})

it('merges independent theme changes and clears only the selected region', () => {
  const start=applyThemeChoiceEdit(EMPTY_THEME_CHOICE,{areas:{cards:'test.frost',dialogs:'test.frost'},snow:{density:20}})
  const changed=applyThemeChoiceEdit(start,{areas:{cards:null},snow:{wind:1},enable:{id:'test.frost',enabled:false}})
  expect(changed.areas).toEqual({dialogs:'test.frost'})
  expect(changed.snow).toMatchObject({density:20,wind:1})
  expect(changed.disabled).toEqual(['test.frost'])
  expect(applyThemeChoiceEdit(changed,{areas:null}).areas).toEqual({})
})

it('compiles built-in transition recipes through the same shader output contract', async () => {
  const files = await runtimeArchive()
  for(const template of ['bloom','ripple','fade']){
    files.set('effects/launchTransition.json',Buffer.from(JSON.stringify({template})))
    const pack=compileTheme(files,'3.1.0-beta.4')
    expect(checkThemeShader(pack.shaders[pack.launchTransition!.shader!])).toContain('u_progress')
  }
  files.set('effects/launchTransition.json',Buffer.from('{"template":"bad"}'))
  expect(()=>compileTheme(files,'3.1.0-beta.4')).toThrow('转场模板')
})

it('keeps the latest HUD edit across remounts, write failures and stale list replies', async () => {
  const session = new HudEditSession()
  const original = structuredClone(DEFAULT_KEVIN_HUD),
    latest = { ...original, enabled: !original.enabled }
  const request = Promise.withResolvers<{ updatedAt: string }>()
  const save = session.save('game', latest, () => request.promise)
  expect(session.current('game', original, '2026-01-01')).toBe(latest)
  request.resolve({ updatedAt: '2026-01-03' })
  await save
  expect(session.current('game', original, '2026-01-02')).toBe(latest)
  expect(session.current('game', original, '2026-01-04')).toBe(original)
  await expect(
    session.save('game', latest, async () => {
      throw Error('disk')
    })
  ).rejects.toThrow('disk')
  expect(session.current('game', original)).toBe(original)
})

it('coalesces snapshots per app while settling every caller on success or failure', async () => {
  let release!: () => void
  const gate = new Promise<void>((ok) => {
    release = ok
  })
  const writer = vi.fn(async (id: string, n: number) => {
    if (id === 'a' && n === 1) {
      await gate
      throw Error('disk')
    }
    return n
  })
  const save = coalescedSave(writer),
    first = save('a', 1),
    second = save('a', 2),
    third = save('a', 3)
  expect(await save('b', 4)).toBe(4)
  const failure = expect(first).rejects.toThrow('disk')
  release()
  await failure
  expect(await Promise.all([second, third])).toEqual([3, 3])
  expect(writer.mock.calls).toEqual([
    ['a', 1],
    ['b', 4],
    ['a', 3]
  ])
})

it('validates layer ownership and expands bleed for movement, blur and tilt', () => {
  expect(isWallpaperDepth({ settings: DEFAULT_PARALLAX, layers: { front: 'front.png' } })).toBe(true)
  for (const layers of [[], null, 42, { front: '../outside.png' }, { other: 'f.png' }])
    expect(isWallpaperDepth({ layers })).toBe(false)
  const baseline = parallaxBleed(1024, 768, DEFAULT_PARALLAX)
  expect(baseline).toBeGreaterThanOrEqual(DEFAULT_PARALLAX.foreground)
  expect(parallaxBleed(1024, 768, { ...DEFAULT_PARALLAX, tilt: 6, blur: 10 })).toBeGreaterThan(baseline + 30)
})

it('loads an independent third-party archive with native and author-defined areas, HUD, snow and shader slots', async () => {
  const files = await runtimeArchive()
  const pack = compileTheme(files, '3.1.0-beta.4')
  expect(pack.manifest.id).toBe('tests.runtime')
  expect(pack.warnings).toEqual([])
  expect(Object.keys(pack.areas)).toEqual(expect.arrayContaining(['launchButton','cards','titlebar']))
  expect(pack.click).toBeDefined()
  expect(pack.hold).toBeDefined()
  expect(pack.pageTransition).toBeUndefined()
  expect(pack.materials.cryo.normal).toBeUndefined()
  expect(pack.shaders['materials/crystal.frag']).not.toContain('u_normal')
  expect(pack.ambience?.accumulation).toBe('dynamic')
  expect(pack.shaders[pack.launchTransition!.shader!]).toContain('u_progress')
  const state = {
    choice: { ...EMPTY_THEME_CHOICE, global: pack.manifest.id },
    packs: [pack],
    warnings: [],
    safe: false
  }
  updateHudTheme(state)
  const selected = {...DEFAULT_KEVIN_HUD, skin: pack.manifest.id}
  expect(themedHudFrame({config:DEFAULT_KEVIN_HUD} as KevinHudFrame).themeSkin).toBeUndefined()
  expect(themedHudFrame({config:selected} as KevinHudFrame).themeSkin).toMatchObject({ snow: true })
  updateHudTheme({ ...state, safe: true })
  expect(themedHudFrame({config:selected} as KevinHudFrame).themeSkin).toBeUndefined()
})

it('filters unscoped decoration and validates bounded recipes and saved choices', () => {
  const warn = vi.fn()
  const css = scopedThemeCss('.rim { opacity:.7 } body { color:red }', 'local.example', new Set(), warn)
  expect(css).toContain('[data-theme-pkg="local.example"] .rim')
  expect(css).not.toContain('body')
  expect(warn).toHaveBeenCalled()
  expect(() => checkThemeShader('void main(){for(int i=0;i<64;i++){ }outColor=vec4(1.0);}')).toThrow(
    '固定次数'
  )
  expect(() => validateChoice({ ...EMPTY_THEME_CHOICE, materials: 'local.example/' })).toThrow()
})
