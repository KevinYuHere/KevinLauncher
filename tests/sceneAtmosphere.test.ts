import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_SNOW,
  BUILTIN_SNOW_SPRITE,
  SCENE_ATMOSPHERE_NONE,
  effectiveSceneAtmosphere,
  isSceneAtmosphereId,
  resolveSceneAtmosphere,
  savedSceneAtmosphere,
  sceneAtmosphereKey,
  sceneAtmosphereOptions,
  shouldMountSceneAtmosphere
} from '../src/shared/sceneAtmosphere'
import { EMPTY_THEME_CHOICE, DEFAULT_AMBIENCE, type ThemePack, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { compileTheme } from '../src/main/services/themePackage'
import {
  hostSceneBrand,
  resolveSceneAtmosphereColor,
  sceneAtmosphereBrandColor
} from '../src/renderer/src/theme/sceneAtmosphereMount'
import { OFFICIAL_SIGNAL_DECK } from '../src/shared/officialExtensions'

afterEach(() => vi.unstubAllGlobals())

function pack(id: string, overrides: Partial<ThemePack> = {}): ThemePack {
  return {
    manifest: {
      schemaVersion: 2,
      minLauncherVersion: '3.1.0',
      id,
      version: '1.0.0',
      name: '测试扩展',
      author: '测试',
      license: 'MIT',
      capabilities: ['ambience'],
      works: ['ambience']
    },
    light: {},
    dark: {},
    materials: {},
    areas: {},
    parameters: [],
    modules: {},
    pages: {},
    patches: {},
    css: {},
    svg: {},
    shaders: {},
    assetNames: [],
    warnings: [],
    ...overrides
  }
}

function library(packs: ThemePack[], disabled: string[] = [], safe = false): ThemeRegistrySnapshot {
  return { choice: { ...EMPTY_THEME_CHOICE, disabled }, packs, safe, warnings: [] }
}

function rainPack(id = 'test.rain') {
  return pack(id, {
    ambienceId: 'carrier',
    ambience: { ...DEFAULT_AMBIENCE, kind: 'digital', density: 30, name: '码雨' }
  })
}

describe('launcher scene atmosphere contract', () => {
  it('defaults to none and rejects malformed saved values', () => {
    expect(savedSceneAtmosphere(undefined)).toBe(SCENE_ATMOSPHERE_NONE)
    expect(savedSceneAtmosphere(null)).toBe(SCENE_ATMOSPHERE_NONE)
    expect(savedSceneAtmosphere('unknown')).toBe(SCENE_ATMOSPHERE_NONE)
    expect(savedSceneAtmosphere('snow/extra')).toBe(SCENE_ATMOSPHERE_NONE)
    expect(isSceneAtmosphereId('none')).toBe(true)
    expect(isSceneAtmosphereId('snow')).toBe(true)
    expect(isSceneAtmosphereId('test.rain')).toBe(true)
    expect(isSceneAtmosphereId('Test.Rain')).toBe(false)
  })

  it('offers built-in none/snow first and keeps the host snow effect without its theme', () => {
    const options = sceneAtmosphereOptions(null)
    expect(options.map(option => [option.id, option.label])).toEqual([
      ['none', '无'],
      ['snow', '下雪']
    ])
    expect(BUILTIN_SNOW.kind).toBe('snow')
    expect(BUILTIN_SNOW.attachment).toBe('snow')
    expect(BUILTIN_SNOW.accumulation).toBe('dynamic')
    expect(BUILTIN_SNOW.thickness).toBeGreaterThan(0)
    expect(BUILTIN_SNOW.density).toBeGreaterThan(0)
    expect(BUILTIN_SNOW.mouse).toBe(true)
    expect(BUILTIN_SNOW.sprite).toBe(undefined)
    expect(BUILTIN_SNOW_SPRITE.startsWith('data:image/svg+xml')).toBe(true)
    expect(resolveSceneAtmosphere(null, 'missing.pack').id).toBe(SCENE_ATMOSPHERE_NONE)
    expect(resolveSceneAtmosphere(null, 'snow').recipe).toBe(BUILTIN_SNOW)
  })

  it('exposes an enabled package ambience as the same global option', () => {
    const state = library([rainPack()])
    const options = sceneAtmosphereOptions(state)
    expect(options.map(option => option.id)).toEqual(['none', 'snow', 'test.rain'])
    expect(options[2]).toMatchObject({
      id: 'test.rain',
      label: '码雨',
      description: '测试扩展',
      recipe: { kind: 'digital' }
    })
    expect(sceneAtmosphereKey(options[2])).toContain('test.rain')
  })

  it('uses the generic kind label when a package omits name', () => {
    const silent = pack('test.signal', {
      ambienceId: 'carrier',
      ambience: { ...DEFAULT_AMBIENCE, kind: 'digital' }
    })
    expect(sceneAtmosphereOptions(library([silent]))[2].label).toBe('码雨')
  })

  it('compiles the optional contribution display name and rejects an oversized one', () => {
    const manifest = {
      schemaVersion: 2,
      minLauncherVersion: '3.1.0',
      id: 'test.rain',
      version: '1.0.0',
      name: '测试扩展',
      author: '测试',
      license: 'MIT',
      capabilities: ['ambience'],
      works: ['ambience']
    }
    const compiled = compileTheme(new Map([
      ['manifest.json', Buffer.from(JSON.stringify(manifest))],
      ['ambience/carrier.json', Buffer.from(JSON.stringify({ kind: 'digital', name: '码雨' }))]
    ]), '3.1.0')
    expect(compiled.ambience?.name).toBe('码雨')
    expect(() => compileTheme(new Map([
      ['manifest.json', Buffer.from(JSON.stringify(manifest))],
      ['ambience/carrier.json', Buffer.from(JSON.stringify({ kind: 'digital', name: '码'.repeat(25) }))]
    ]), '3.1.0')).toThrow()
  })

  it('honours works/capability declarations and ignores private ambience', () => {
    const noWork = pack('test.private', {
      manifest: {
        ...pack('test.private').manifest,
        works: ['theme']
      },
      ambienceId: 'carrier',
      ambience: { ...DEFAULT_AMBIENCE, kind: 'digital' }
    })
    expect(sceneAtmosphereOptions(library([noWork]))).toHaveLength(2)
  })

  it('removes a disabled or uninstalled contribution but preserves the explicit saved value', () => {
    const enabled = library([rainPack()])
    expect(effectiveSceneAtmosphere(enabled, 'test.rain')).toBe('test.rain')

    const disabled = library([rainPack()], ['test.rain'])
    expect(effectiveSceneAtmosphere(disabled, 'test.rain')).toBe(SCENE_ATMOSPHERE_NONE)
    expect(sceneAtmosphereOptions(disabled).map(option => option.id)).not.toContain('test.rain')
    expect(savedSceneAtmosphere('test.rain')).toBe('test.rain')

    const uninstalled = library([])
    expect(effectiveSceneAtmosphere(uninstalled, 'test.rain')).toBe(SCENE_ATMOSPHERE_NONE)
    expect(resolveSceneAtmosphere(uninstalled, 'test.rain').id).toBe(SCENE_ATMOSPHERE_NONE)

    // Re-enabling the same package restores the untouched explicit value.
    expect(effectiveSceneAtmosphere(library([rainPack()]), 'test.rain')).toBe('test.rain')
  })

  it('ignores every package contribution in safe mode', () => {
    const state = library([rainPack()], [], true)
    expect(sceneAtmosphereOptions(state).map(option => option.id)).toEqual(['none', 'snow'])
    expect(effectiveSceneAtmosphere(state, 'test.rain')).toBe(SCENE_ATMOSPHERE_NONE)
  })

  it('follows each active app colour for Signal Deck without owning the selection', () => {
    const signal = rainPack(OFFICIAL_SIGNAL_DECK)
    signal.source = 'bundled'
    signal.manifest.accentSource = 'app'
    signal.ambience = {
      ...signal.ambience!,
      color: '#17468C',
      signalField: 'filament'
    }
    const state = library([signal])
    const rain = resolveSceneAtmosphere(state, OFFICIAL_SIGNAL_DECK)
    const key = sceneAtmosphereKey(rain)

    // Two different apps switch the rain colour immediately; neither falls back
    // to the retired fixed #17468C and the launcher-global selection/key is
    // independent from that app context.
    expect(sceneAtmosphereBrandColor(rain, '#E7395C')).toBe('#E7395C')
    expect(sceneAtmosphereBrandColor(rain, '#00BB00')).toBe('#00BB00')
    expect(sceneAtmosphereKey(rain)).toBe(key)
    expect(effectiveSceneAtmosphere(state, OFFICIAL_SIGNAL_DECK)).toBe(OFFICIAL_SIGNAL_DECK)
    expect(savedSceneAtmosphere(OFFICIAL_SIGNAL_DECK)).toBe(OFFICIAL_SIGNAL_DECK)

    // No app, an invalid value and every non-Signal package keep their authored
    // launcher fallback. Host snow is never retinted.
    expect(sceneAtmosphereBrandColor(rain, null)).toBeUndefined()
    expect(sceneAtmosphereBrandColor(rain, '')).toBeUndefined()
    expect(sceneAtmosphereBrandColor(rain, '#12')).toBeUndefined()
    expect(sceneAtmosphereBrandColor(resolveSceneAtmosphere(state, 'snow'), '#E7395C'))
      .toBeUndefined()
    expect(sceneAtmosphereBrandColor({ ...rain, recipe: { ...rain.recipe!, kind: 'snow' } }, '#E7395C'))
      .toBeUndefined()
    expect(sceneAtmosphereBrandColor(resolveSceneAtmosphere(library([rainPack('test.rain')]), 'test.rain'), '#E7395C'))
      .toBeUndefined()
  })

  it('uses the current host brand when the app has no explicit colour', () => {
    const signal = rainPack(OFFICIAL_SIGNAL_DECK)
    signal.source = 'bundled'
    signal.manifest.accentSource = 'app'
    signal.ambience = {
      ...signal.ambience!,
      color: '#17468C',
      signalField: 'filament'
    }
    const rain = resolveSceneAtmosphere(library([signal]), OFFICIAL_SIGNAL_DECK)
    const snow = resolveSceneAtmosphere(library([signal]), 'snow')
    const thirdParty = resolveSceneAtmosphere(library([rainPack('test.rain')]), 'test.rain')

    // Explicit/auto app colour wins; without it the already-painted host brand
    // (global theme palette or the centralized CSS default) owns the rain.
    expect(resolveSceneAtmosphereColor(rain, '#E7395C', '#3778e5')).toBe('#E7395C')
    expect(resolveSceneAtmosphereColor(rain, null, '#3778e5')).toBe('#3778e5')
    expect(resolveSceneAtmosphereColor(rain, '', '#7ED8FF')).toBe('#7ED8FF')
    expect(resolveSceneAtmosphereColor(rain, '#12', '#7ED8FF')).toBe('#7ED8FF')
    // A previous app's red can never leak through an absent app colour.
    expect(resolveSceneAtmosphereColor(rain, undefined, '#3778e5')).not.toBe('#E7395C')
    expect(resolveSceneAtmosphereColor(snow, '#E7395C', '#3778e5')).toBeUndefined()
    expect(resolveSceneAtmosphereColor(thirdParty, '#E7395C', '#3778e5')).toBeUndefined()
  })

  it('reads the host brand actually painted by the app host and its palette', () => {
    const host = {}
    const values: Record<string, string> = { '--brand': '#3778e5' }
    vi.stubGlobal('document', { documentElement: host, querySelector: () => host })
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: (name: string) => values[name] ?? ''
    }))

    expect(hostSceneBrand()).toBe('#3778e5')
    // A theme palette update changes the scoped app-host brand.
    values['--brand'] = '#7ED8FF'
    expect(hostSceneBrand()).toBe('#7ED8FF')
    values['--brand'] = 'not-a-colour'
    expect(hostSceneBrand()).toBeUndefined()
  })

  it('restores Signal Deck brand rain when the extension is re-enabled, without rewriting config', () => {
    const signal = rainPack(OFFICIAL_SIGNAL_DECK)
    signal.source = 'bundled'
    signal.manifest.accentSource = 'app'
    const enabled = library([signal])
    const disabled = library([signal], [OFFICIAL_SIGNAL_DECK])

    expect(effectiveSceneAtmosphere(disabled, OFFICIAL_SIGNAL_DECK)).toBe(SCENE_ATMOSPHERE_NONE)
    expect(resolveSceneAtmosphere(disabled, OFFICIAL_SIGNAL_DECK).id).toBe(SCENE_ATMOSPHERE_NONE)
    // Disabling is a runtime fallback only; the explicit launcher value is kept.
    expect(savedSceneAtmosphere(OFFICIAL_SIGNAL_DECK)).toBe(OFFICIAL_SIGNAL_DECK)

    const restored = resolveSceneAtmosphere(enabled, OFFICIAL_SIGNAL_DECK)
    expect(restored.id).toBe(OFFICIAL_SIGNAL_DECK)
    expect(sceneAtmosphereBrandColor(restored, '#E7395C')).toBe('#E7395C')
  })

  it('resolves exactly one layer and changes its key across contributions', () => {
    const state = library([rainPack()])
    const snow = resolveSceneAtmosphere(state, 'snow')
    const rain = resolveSceneAtmosphere(state, 'test.rain')
    expect(snow.id).not.toBe(rain.id)
    expect(sceneAtmosphereKey(snow)).not.toBe(sceneAtmosphereKey(rain))
    expect(resolveSceneAtmosphere(state, 'test.rain').id).toBe('test.rain')
  })

  it('mounts only while active and motion is allowed', () => {
    const snow = resolveSceneAtmosphere(null, 'snow')
    const none = resolveSceneAtmosphere(null, 'none')
    expect(shouldMountSceneAtmosphere(true, false, snow)).toBe(true)
    expect(shouldMountSceneAtmosphere(false, false, snow)).toBe(false)
    expect(shouldMountSceneAtmosphere(true, true, snow)).toBe(false)
    expect(shouldMountSceneAtmosphere(true, false, none)).toBe(false)
  })
})
