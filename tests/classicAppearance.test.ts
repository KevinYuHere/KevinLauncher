import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { normalizeLauncherConfig } from '../src/main/services/configValidation'
import { availableSelection, classicCatalog, effectWorks, effectiveClassicGlass, nativeLaunchWork, surfaceWorks } from '../src/shared/classicAppearance'
import { applyThemeChoiceEdit, resolveThemeSlot, validateChoice } from '../src/shared/themeChoice'
import { OFFICIAL_CLASSICS } from '../src/shared/officialExtensions'
import { EMPTY_THEME_CHOICE, offersThemeWork, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { DEFAULT_GLASS_APPEARANCE, MATERIAL_DEFAULTS } from '../src/shared/types'

const archive = unzipSync(readFileSync(join(process.cwd(), 'theme-sdk', OFFICIAL_CLASSICS + '.kltheme')))
const files = new Map(Object.entries(archive).map(([name, value]) => [name, Buffer.from(value)]))
const classic = {...compileTheme(files, '3.0.0'), source:'bundled' as const}
const selected = validateChoice({ ...EMPTY_THEME_CHOICE,
  global:'mitia', click:'starsnow', launchTransition:'gravity', materials:OFFICIAL_CLASSICS+'/astral'
})
const enabled: ThemeRegistrySnapshot = {packs:[classic], choice:selected, safe:false, warnings:[]}
const disabled = {...enabled, choice:applyThemeChoiceEdit(selected,{enable:{id:OFFICIAL_CLASSICS, enabled:false}})}

describe('classic package contributions', () => {
  it('loads two themes and their styles, two materials, three launch works and two independent interactions', () => {
    expect(classic.warnings).toEqual([])
    expect(classic.svg[classic.manifest.preview!]).toContain('viewBox="0 0 720 240"')
    const catalog = classicCatalog(enabled)!
    expect(catalog.themes.map(t => t.id)).toEqual(['starsnow','mitia'])
    expect(catalog.stylesheet).toContain("[data-special-transition='mitia']")
    expect(catalog.themes[1].tokens['--mt-violet']).toMatch(/^#/)
    expect(catalog.materials.map(w => w.id)).toEqual(['starfrost','astral'])
    expect(catalog.launch.map(w => w.id)).toEqual(['gravity','shatter','nova'])
    expect(catalog.clicks.map(w => w.id)).toEqual(['starsnow','mitia'])
    expect(offersThemeWork(classic, 'theme')).toBe(false)
  })
  it('withdraws works from pickers and live renderers and restores the same saved choices when re-enabled', () => {
    for (const unavailable of [disabled, {...enabled,safe:true}, {...enabled,packs:[]}, {...enabled,packs:[{...classic,source:undefined}]}]) {
      expect(classicCatalog(unavailable)).toBeUndefined()
      expect(effectiveClassicGlass(MATERIAL_DEFAULTS.astral, unavailable)).toEqual(DEFAULT_GLASS_APPEARANCE)
      expect(nativeLaunchWork('gravity', unavailable)).toBe('none')
      expect(effectWorks('click',unavailable).map(w => w.id)).toEqual(['off'])
      expect(effectWorks('launchTransition',unavailable).map(w => w.id)).not.toContain('nova')
      expect(availableSelection('starsnow', unavailable)).toBe(false)
    }
    const restored = {...disabled,choice:applyThemeChoiceEdit(disabled.choice,{enable:{id:OFFICIAL_CLASSICS,enabled:true}})}
    expect(restored.choice).toEqual(selected)
    expect(effectiveClassicGlass(MATERIAL_DEFAULTS.astral,restored)).toEqual(MATERIAL_DEFAULTS.astral)
    expect(nativeLaunchWork('gravity',restored)).toBe('gravity')
  })
  it('preserves old global slots on disk while launcher themes, regions and app glass keep ownership', () => {
    const saved = validateChoice({...selected, ambience: 'off', pageTransition: 'starsnow'})
    const themed = applyThemeChoiceEdit(saved,{global:'local.ice',areas:{cards:'mitia',launchButton:'starsnow'}})
    expect(validateChoice(themed)).toMatchObject({materials:OFFICIAL_CLASSICS+'/astral', click:'starsnow',
      hold:'starsnow', ambience:'off', pageTransition:'starsnow', launchTransition:'gravity'})
    for (const slot of ['materials','ambience','pageTransition'] as const) {
      expect(resolveThemeSlot(themed, [], slot)).toBe('local.ice')
      expect(resolveThemeSlot(themed, ['cards'], slot)).toBe('mitia')
      expect(resolveThemeSlot({...saved,global:null}, [], slot)).toBeNull()
    }
    expect(resolveThemeSlot(themed,['cards'],'click')).toBe('starsnow')
    expect(resolveThemeSlot(themed,['cards'],'hold')).toBe('starsnow')
    expect(resolveThemeSlot(themed,['launchButton'],'launchTransition')).toBeNull()
    for (const glass of [DEFAULT_GLASS_APPEARANCE, MATERIAL_DEFAULTS.mica])
      expect(effectiveClassicGlass(glass, {...enabled, choice:themed})).toBe(glass)
    expect(effectiveClassicGlass(null, {...enabled, choice:themed})).toBe(DEFAULT_GLASS_APPEARANCE)
  })
  it('migrates previous area selections once and preserves explicit launcher and app overrides', () => {
    const migrated = validateChoice({...EMPTY_THEME_CHOICE, independentEffects:undefined, global:'mitia',areas:{clickEffect:'starsnow'}})
    expect(migrated).toMatchObject({click:'starsnow', hold:'starsnow', launchTransition:'mitia',areas:{}})
    expect(validateChoice(migrated)).toEqual(migrated)
    const config = normalizeLauncherConfig({apps:[],launcher:{themeAreas:{clickEffect:'mitia',sidebar:'starsnow'}}})
    expect(config.launcher).toMatchObject({legacyClickWork:'mitia',themeAreas:{sidebar:'starsnow'}})
    expect(config.launcher?.themeAreas).not.toHaveProperty('clickEffect')
  })
  it('offers only the public works in a manifest while preserving private material and ambience recipes', () => {
    const pack = compileTheme(new Map([
      ['manifest.json', Buffer.from(JSON.stringify({...classic.manifest,preview:undefined,id:'test.crystal',capabilities:['materials','ambience','effects','transitions'],works:['theme','click','launchTransition']}))],
      ['materials/ice.json', Buffer.from('{"name":"Ice"}')], ['ambience/snow.json',Buffer.from('{"kind":"snow"}')],
      ['effects/hold.json',Buffer.from('{"kind":"spark"}')], ['effects/launchTransition.json',Buffer.from('{"template":"bloom"}')]
    ]), '3.0.0')
    expect(offersThemeWork(pack,'click')).toBe(true)
    expect(offersThemeWork(pack,'launchTransition')).toBe(true)
    expect(offersThemeWork(pack,'materials')).toBe(false)
    expect(offersThemeWork(pack,'ambience')).toBe(false)
    const published = {...pack, manifest:{...pack.manifest, id:'studio.surfaces',works:['materials','ambience'] as ('materials'|'ambience')[]},
      materials:{ice:pack.materials.ice, crystal:{...pack.materials.ice,name:'Crystal'}}}
    const state = {...enabled, packs:[pack, published]}
    expect(surfaceWorks('materials',state).map(w=>w.value)).toEqual(['studio.surfaces/ice','studio.surfaces/crystal'])
    expect(surfaceWorks('ambience',state).map(w=>[w.value,w.scope])).toEqual([['studio.surfaces','ambience.snow']])
    const paused = {...state,choice:applyThemeChoiceEdit(state.choice,{enable:{id:'studio.surfaces',enabled:false}})}
    expect(surfaceWorks('materials',paused)).toEqual([])
    expect(surfaceWorks('ambience',paused)).toEqual([])
    expect(pack.materials.ice.name).toBe('Ice')
    expect(pack.ambience?.kind).toBe('snow')
  })
})
