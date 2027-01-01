import { afterEach, describe, expect, it } from 'vitest'
import { applyThemeChoiceEdit, resolveThemeSlot, validateChoice } from '../src/shared/themeChoice'
import { boundThemeValues } from '../src/shared/themeParameters'
import { DEFAULT_HUD_SKIN_ID, EMPTY_THEME_CHOICE, themeParameterKey } from '../src/shared/themePack'
import {
  DEFAULT_KEVIN_HUD,
  isKevinHudConfig,
  normalizeKevinHudConfig,
  patchHudSkin,
  resolveHudSkinConfig,
  selectHudSkin,
  type KevinHudFrame
} from '../src/shared/kevinHud'
import { compileTheme } from '../src/main/services/themePackage'
import { updateHudTheme, themedHudFrame } from '../src/main/services/themeHudSkin'
import { resolvePackPalette } from '../src/renderer/src/theme/paletteTokens'

const id = 'test.studio'
function archive(additions: Record<string, unknown> = {}, schemaVersion = 2) {
  const files = {
    'manifest.json': {
      id,
      schemaVersion,
      version: '1.0.0',
      minLauncherVersion: '1.0.0',
      name: '测试',
      author: '本地',
      license: 'MIT',
      capabilities: [
        'areas',
        'parameters',
        'hud',
        'modules',
        'transitions',
        'effects',
        'ambience',
        'materials'
      ]
    },
    'areas/targets.json': {
      targets: Object.fromEntries(
        Array.from({ length: 72 }, (_, i) => ['page.author.panel' + i, { shape: 'crystal', cut: i % 24 }])
      )
    },
    'materials/cryo.json': { name: '冰' },
    'ambience/snow.json': { kind: 'snow' },
    'effects/click.json': { kind: 'ring', color: '#123456' },
    'effects/hold.json': { kind: 'spark' },
    'effects/pageTransition.json': { template: 'fade', sweepMs: 420 },
    'effects/launchTransition.json': { template: 'ripple', sweepMs: 850 },
    'hud/skin.json': { shape: 'crystal', radius: 9 },
    ...additions
  }
  return new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(JSON.stringify(v))]))
}
describe('host-owned screen transitions', () => {
  const path = 'effects/launchTransition.json'
  const recipe = {runtime:'screen-pass',screenPass:'sobel'}
  it('compiles only the three supported launch passes and maps existing enum choices', () => {
    const param = {scope:'transition.launch',id:'variant',name:'轨迹',kind:'enum',default:'wire',
      options:[{value:'wire',label:'线框'}],bindings:[{to:'transition',property:'screenPass',values:{wire:'prism'}}]}
    const pack = compileTheme(archive({[path]:recipe,'parameters.json':{parameters:[param]}}),'3.1.0')
    expect(pack.launchTransition).toEqual({...recipe,sweepMs:950})
    expect(boundThemeValues(pack,'transition.launch','transition',{})).toEqual({screenPass:'prism'})
    for (const bad of [{...recipe,screenPass:'arbitrary'}, {...recipe,shader:'effects/inject.frag'}, {...recipe,template:'fade'}])
      expect(() => compileTheme(archive({[path]:bad}),'3.1.0')).toThrow()
    expect(() => compileTheme(archive({'effects/pageTransition.json':recipe}),'3.1.0')).toThrow()
    expect(() => compileTheme(archive({[path]:recipe,'parameters.json':{parameters:[{...param,
      bindings:[{to:'transition',property:'screenPass',values:{wire:'rogue'}}]}]}}),'3.1.0')).toThrow()
  })
  it('compiles the shared rain-sweep runtime for both page and launch transitions', () => {
    const launch = {runtime:'rain-sweep',direction:'down',sweepMs:900}
    const pack = compileTheme(archive({[path]:launch}),'3.1.0')
    expect(pack.launchTransition).toEqual(launch)
    expect(pack.pageTransition).toEqual({sweepMs:420,shader:'@builtin/fade'})
    const page = compileTheme(archive({'effects/pageTransition.json':{runtime:'rain-sweep'}}),'3.1.0')
    expect(page.pageTransition).toEqual({runtime:'rain-sweep',direction:'right',sweepMs:720})
    expect(page.launchTransition?.sweepMs).toBe(850)
    for (const bad of [
      {...launch, shader:'effects/inject.frag'},
      {...launch, template:'fade'},
      {...launch, screenPass:'sobel'},
      {...launch, direction:'sideways'}
    ])
      expect(() => compileTheme(archive({[path]:bad}),'3.1.0')).toThrow()
    for (const direction of ['left','right','up','down'] as const) {
      const pack = compileTheme(archive({'effects/pageTransition.json':{runtime:'rain-sweep',direction}}),'3.1.0')
      expect(pack.pageTransition).toEqual({runtime:'rain-sweep',direction,sweepMs:720})
    }
  })
})
const field = {
  scope: 'material.cryo',
  id: 'grain',
  name: '冰晶',
  kind: 'number',
  min: 0,
  max: 1,
  default: 0.2,
  bindings: [
    { to: 'uniform', property: 'u_custom_grain' },
    { to: 'material', property: 'grain' }
  ]
}
function compile(additions: Record<string, unknown> = {}) {
  return compileTheme(archive(additions), '2.0.0')
}

describe('semantic appearance protocol', () => {
  it('applies sparse authored palettes to compatible native properties and keeps each contrast source independent', () => {
    const pack = compile({'tokens.json':{
      light:{fg2:'#123456', 'chrome-fg2':'#345678', glass:'#ddeeff', rim:'#123456', sheen:'#abcdef'},
      dark:{brand:'#ffffff', 'chrome-fg2':'#fedcba'}
    }})
    const native = {getPropertyValue:(name:string) => name === '--fg' ? 'rgba(16, 19, 26, 1)' : 'rgba(255,255,255,1)'} as CSSStyleDeclaration
    const {properties} = resolvePackPalette(pack,native,false,false)
    expect(properties).toEqual({'--fg-2':'#123456','--chrome-fg-2':'#fedcba','--glass':'#ddeeff',
      '--glass-rim':'inset 0 1px 0 #123456','--glass-sheen':'linear-gradient(#abcdef, transparent)'})
    expect(resolvePackPalette(pack,native,false,true).properties).toEqual({'--fg-2':'#123456','--chrome-fg-2':'#fedcba'})
    const dark = {getPropertyValue:() => '#ffffff'} as unknown as CSSStyleDeclaration
    expect(resolvePackPalette(pack,dark,false,false).properties['--on-brand']).toBe('#10131a')
  })

  it('reads all RGB channels and carries the selected brand through the full palette', () => {
    const pack = compile({'tokens.json': {
      light:{brand:'#19675D', 'chrome-fg':'#183531'},
      dark:{brand:'#93DAC8', 'chrome-fg':'#E9FAF3'}
    }})
    const native = {getPropertyValue:(key:string) => key === '--fg' ? '#00FFFF' : 'rgb(83 12 37)'} as CSSStyleDeclaration
    const {properties} = resolvePackPalette(pack,native,false,false)
    expect(properties).toMatchObject({
      '--chrome-fg':'#183531', '--brand':'#93DAC8', '--on-brand':'#10131a',
      '--brand-line':'rgba(147, 218, 200, 0.500)', '--brand-dim':'rgba(147, 218, 200, 0.180)'
    })
    const manual = resolvePackPalette(pack,native,true,false,{},'#553366')
    expect(manual.colors.brand).toBe('#553366')
    for (const name of ['--brand','--brand-line','--brand-dim','--brand-hover','--on-brand'])
      expect(manual.properties[name]).toBeUndefined()
  })
  it('compiles unrestricted semantic targets, independent effects and rejects an older manifest', () => {
    const pack = compile()
    expect(Object.keys(pack.areas)).toHaveLength(72)
    expect(pack.click?.kind).toBe('ring')
    expect(pack.hold?.kind).toBe('spark')
    expect(pack.pageTransition?.sweepMs).toBe(420)
    expect(pack.launchTransition?.sweepMs).toBe(850)
    expect(() => compileTheme(archive({}, 1), '2.0.0')).toThrow()
  })
  it('uses one pointer work across all targets while preserving local material choices', () => {
    const base = validateChoice({
      ...EMPTY_THEME_CHOICE,
      global: id,
      click: 'starsnow',
      scopes: {
        'page.home': { click: 'off', hold: id },
        'module.clock': { materials: id + '/cryo' },
        'module.clock.face': { click: 'mitia' }
      }
    })
    const path = ['page.home', 'module.clock', 'module.clock.face']
    expect(resolveThemeSlot(base, path, 'click')).toBe('starsnow')
    expect(resolveThemeSlot(base, path, 'hold')).toBe('starsnow')
    expect(resolveThemeSlot(base, path, 'materials')).toBe(id + '/cryo')
    const off = applyThemeChoiceEdit(base, {click:'off'})
    expect(resolveThemeSlot(off,path,'hold')).toBe('off')
    expect(resolveThemeSlot(off,[],'click')).toBe('off')
    expect(() => applyThemeChoiceEdit(base, {scopes:{cards:{click:'mitia'}}})).toThrow('启动器统一设置')
  })
  it('retains old hold-only choices when changing theme and rejects edits to retired global effects', () => {
    const fromOld = validateChoice({ ...EMPTY_THEME_CHOICE, hold: id })
    expect(fromOld.click).toBe(id)
    expect(fromOld.hold).toBe(id)
    expect(applyThemeChoiceEdit(fromOld, {click:'off'})).toMatchObject({click:'off', hold:'off'})
    expect(() => applyThemeChoiceEdit(fromOld, {ambience:'off'} as never)).toThrow('全局材质与动效设置已移除')
    expect(applyThemeChoiceEdit(fromOld, {global: 'default'})).toMatchObject({click:id, hold:id})
  })
  it('validates bounded controls, local references and independently qualified parameter values', () => {
    const surface = {
      kind: 'surface',
      width: 160,
      height: 100,
      layers: [{ shape: 'ellipse', x: 'grain', y: 18, width: 10, height: 10 }],
      handles: [{ id: 'xy', label: '拖动', x: 'grain', y: 'level' }]
    }
    const list = [
      { ...field, control: surface },
      { ...field, id: 'level', bindings: [] },
      { ...field, scope: 'theme', default: 0.88 }
    ]
    const pack = compile({ 'parameters.json': { parameters: list } })
    const prefs = { [themeParameterKey(id, 'material.cryo', 'grain')]: 0.5 }
    expect(boundThemeValues(pack, 'material.cryo', 'material', prefs)).toEqual({ grain: 0.5 })
    expect(boundThemeValues(pack, 'theme', 'material', prefs)).toEqual({ grain: 0.88 })
    expect(boundThemeValues(pack, 'material.cryo', 'uniform', prefs)).toEqual({ u_custom_grain: 0.5 })
    expect(() => compile({ 'parameters.json': { parameters: [list[0]] } })).toThrow('坐标')
    expect(() => compile({ 'parameters.json': { parameters: [{ ...field, default: 1.4 }] } })).toThrow(
      '默认值'
    )
    expect(() => compile({ 'pages/main.json': { name: '页面', modules: ['missing'] } })).toThrow('不存在')
    expect(() => compile({ 'areas/constructor.json': { cut: 2 } })).toThrow()
  })
})
describe('per-application HUD skin profiles', () => {
  afterEach(() => updateHudTheme({ packs: [], safe: false }))
  it('keeps authored settings and selected skin per app across normalization, copying and app-specific resolution', () => {
    const p1 = {
      scope: 'hud',
      id: 'intensity',
      name: '透明度',
      kind: 'number',
      default: 1,
      min: 0,
      max: 1,
      bindings: [{ to: 'hud', property: 'opacity' }]
    }
    const p2 = {
      ...p1,
      id: 'snow',
      default: 4,
      max: 14,
      bindings: [{ to: 'ambience', property: 'thickness' }]
    }
    const pack = compile({ 'parameters.json': { parameters: [p1, p2] } })
    updateHudTheme({
      packs: [pack],
      safe: false
    })
    let config = patchHudSkin(
      { ...DEFAULT_KEVIN_HUD, foregroundOpacity: 0.6 },
      DEFAULT_HUD_SKIN_ID,
      { radius: 18 },
      {}
    )
    config = patchHudSkin(config, id, { radius: 4, backgroundOpacity: 0.3 }, { intensity: 0.5, snow: 12 })
    config = selectHudSkin(config, id)
    expect(isKevinHudConfig(config)).toBe(true)
    const copy = normalizeKevinHudConfig(JSON.parse(JSON.stringify(config)))
    expect(copy).toEqual(config)
    const frame = (c: typeof config) => themedHudFrame({ config: c } as KevinHudFrame)
    expect(frame(copy)).toMatchObject({
      config: { foregroundOpacity: 0.3, backgroundOpacity: 0.3, radius: 4 },
      themeSkin: { thickness: 12, shape: 'crystal' }
    })
    expect(frame({ ...copy, foregroundOpacity: 0 }).config.foregroundOpacity).toBe(0)
    expect(frame(selectHudSkin(copy, 'missing.theme')).config.radius).toBe(18)
    expect(frame(selectHudSkin(copy, 'missing.theme')).themeSkin).toBeUndefined()
    expect(frame(selectHudSkin(copy, DEFAULT_HUD_SKIN_ID)).config.radius).toBe(18)
    expect(resolveHudSkinConfig(copy, id).radius).toBe(4)
    expect(frame(selectHudSkin(DEFAULT_KEVIN_HUD, null)).themeSkin).toBeUndefined()
    expect(frame(selectHudSkin(DEFAULT_KEVIN_HUD, id)).themeSkin?.thickness).toBe(4)
    expect(frame(selectHudSkin(copy, 'off')).themeSkin).toBeUndefined()
  })
})
