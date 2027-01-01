import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { canonicalPackEntry } from '../theme-sdk/pack-entries.mjs'
import { compileTheme } from '../src/main/services/themePackage'
import { effectWorks, glassEditorSelection, surfaceWorks } from '../src/shared/classicAppearance'
import { resolveSceneAtmosphere, shouldMountSceneAtmosphere } from '../src/shared/sceneAtmosphere'
import { SPECIAL_AREAS } from '../src/shared/specialTheme'
import { OFFICIAL_QINGLAN as id, isReservedPackId } from '../src/shared/officialExtensions'
import { applyThemeChoiceEdit, resolveThemeSlot } from '../src/shared/themeChoice'
import { EMPTY_THEME_CHOICE, offersThemeWork, themeParameterKey, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { boundThemeValues } from '../src/shared/themeParameters'
import { resolvePackPalette } from '../src/renderer/src/theme/paletteTokens'
import { contrastRatio, parseCssColor, relativeLuminance } from '../src/renderer/src/contrastColors'
import { MATERIAL_DEFAULTS } from '../src/shared/types'

const source = resolve('theme-sdk', id)
const archive = readFileSync(source + '.kltheme')
const files = new Map(Object.entries(unzipSync(archive)).map(([name, value]) => [name, Buffer.from(value)]))
const pack = { ...compileTheme(files, '3.1.7-beta.11'), source: 'bundled' as const }
const state: ThemeRegistrySnapshot = { packs: [pack], choice: EMPTY_THEME_CHOICE, safe: false, warnings: [] }

describe('Qinglan artwork and material', () => {
  it('ships the same original sources and compiled archive in the SDK and the app', () => {
    const sdk = unzipSync(readFileSync(resolve('theme-sdk', 'KevinLauncher-Theme-SDK.zip')))
    const names = readdirSync(source, { recursive: true, withFileTypes: true })
      .filter(file => file.isFile())
      .map(file => relative(source, join(file.parentPath, file.name)).replaceAll('\\', '/'))
    expect([...files.keys()].sort()).toEqual(names.sort())
    expect(Buffer.from(sdk[id + '.kltheme']).equals(archive)).toBe(true)
    for (const [name, bytes] of files) {
      expect(bytes.equals(canonicalPackEntry(name, readFileSync(join(source, name)))), name).toBe(true)
      expect(Buffer.from(sdk[id + '/' + name]).equals(bytes), name).toBe(true)
    }
    expect(pack.warnings).toEqual([])
    expect(isReservedPackId(id)).toBe(true)
    expect(pack.manifest).toMatchObject({ id, name: '青岚', preview: 'assets/landscape.svg' })
    expect(pack.svg[pack.manifest.preview!]).toContain('viewBox="0 0 1440 436"')
    for (const css of Object.values(pack.css)) {
      expect(css).not.toMatch(/https?:|javascript:|data:|@import/)
      expect(css).toContain('[data-theme-pkg="' + id + '"]')
    }
    expect(Object.keys(pack.shaders)).toHaveLength(0)
    expect(Object.keys(pack.modules)).toHaveLength(0)
  })

  it('confines the landscape to the homepage and honors the clear selection', () => {
    const key = themeParameterKey(id, 'theme', 'landscape')
    expect(boundThemeValues(pack, 'theme', 'area', {}).css).toBe('areas/river.css')
    expect(boundThemeValues(pack, 'theme', 'area', { [key]: 'mist' }).css).toBe('areas/mist.css')
    expect(boundThemeValues(pack, 'theme', 'area', { [key]: 'clear' }).css).toBeUndefined()
    expect(pack.areas['page.home'].css).toBeUndefined()
    expect(pack.areas['page.home'].inheritArtwork).toBe(true)
    for (const area of SPECIAL_AREAS) {
      const recipe = pack.areas[area.id]
      expect(recipe?.inheritArtwork, area.id).toBe(false)
      if (recipe.css) expect(pack.css[recipe.css], area.id).toBeTruthy()
    }
    expect(pack.areas.launchButton).toMatchObject({ shape:'native', cut:0, ripple:true })
  })

  it('keeps visual choices independent and leaves unavailable work out of the menus', () => {
    expect(offersThemeWork(pack, 'theme')).toBe(true)
    expect(EMPTY_THEME_CHOICE.global).toBeNull()
    const before = applyThemeChoiceEdit(EMPTY_THEME_CHOICE, { click:'off', areas:{ cards:'default' } })
    const after = applyThemeChoiceEdit(before, { global:id })
    expect(resolveThemeSlot(after, ['cards'], 'theme')).toBe('default')
    expect(resolveThemeSlot(after, ['launchButton'], 'theme')).toBe(id)
    expect(resolveThemeSlot(after, [], 'launchTransition')).toBeNull()
    expect(resolveThemeSlot(after, [], 'click')).toBe('off')
    expect(effectWorks('click', state)).toContainEqual({ id, label:'青岚' })
    expect(effectWorks('launchTransition', state).map(work => work.id)).not.toContain(id)
    expect(surfaceWorks('materials', state).map(work => work.value)).toEqual([id + '/pool'])
    const active = resolveSceneAtmosphere(state, id)
    expect(active).toMatchObject({ id, label:'流萤', recipe:{kind:'fireflies', accumulation:'off'} })
    expect(shouldMountSceneAtmosphere(true, true, active)).toBe(false)
    expect(shouldMountSceneAtmosphere(false, false, active)).toBe(false)
    const disabled = { ...state, choice: applyThemeChoiceEdit(after, { enable:{ id, enabled:false } }) }
    for (const registry of [disabled, { ...state, safe:true }]) {
      expect(surfaceWorks('materials', registry)).toHaveLength(0)
      expect(effectWorks('click', registry).map(work => work.id)).not.toContain(id)
      expect(resolveSceneAtmosphere(registry, id).id).not.toBe(id)
    }
  })

  it('shows the actual theme glass without overwriting an app selection', () => {
    const themed = { ...state, choice: applyThemeChoiceEdit(state.choice, { global:id }) }
    const pool = { value:id + '/pool' }
    const linked = glassEditorSelection(MATERIAL_DEFAULTS.blur, themed)
    expect(linked.inherited).toMatchObject(pool)
    expect(linked.current).toBe(linked.inherited)
    expect(linked.pinned).toBeUndefined()
    expect(glassEditorSelection(MATERIAL_DEFAULTS.blur, state).current).toBeUndefined()
    expect(glassEditorSelection(MATERIAL_DEFAULTS.mica, themed).current).toBeUndefined()
    const pinned = { ...MATERIAL_DEFAULTS.blur, work:pool.value }
    expect(glassEditorSelection(pinned, state).pinned).toMatchObject(pool)
    expect(glassEditorSelection(pinned, { ...themed, safe:true }).current).toBeUndefined()
  })

  it('uses a legible accent in both light and dark glass without replacing manual settings', () => {
    for (const [base, brand] of [['#10131a', '#19675D'], ['#ffffff', '#93DAC8']]) {
      const native = {getPropertyValue:() => base} as unknown as CSSStyleDeclaration
      const { properties } = resolvePackPalette(pack, native, false, false)
      expect(properties['--brand']).toBe(brand)
      const y = (name: string) => relativeLuminance(parseCssColor(properties[name])!)
      for (const fill of ['--brand','--brand-hover']) expect(contrastRatio(y(fill), y('--on-brand'))).toBeGreaterThanOrEqual(4.5)
      const manual = resolvePackPalette(pack, native, true, true, {}, '#A23A10')
      expect(manual.colors.brand).toBe('#A23A10')
      for (const name of ['--glass','--glass-rim','--glass-sheen','--brand','--on-brand'])
        expect(manual.properties[name]).toBeUndefined()
    }
  })
})
