import { afterEach, describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { themedHudFrame, updateHudTheme } from '../src/main/services/themeHudSkin'
import {
  applyHudSkinChoice,
  hudSkinChoices,
  hudSkinExtensions,
  hudSkinSelection
} from '../src/shared/hudSkinExtensions'
import {
  DEFAULT_KEVIN_HUD,
  normalizeKevinHudConfig,
  type KevinHudConfig,
  type KevinHudFrame
} from '../src/shared/kevinHud'
import { EMPTY_THEME_CHOICE } from '../src/shared/themePack'
import { emptyModuleData } from '../src/shared/themeModules'

const id = 'studio.hud-fixture'

function fixture(variants: unknown, extra: Record<string, unknown> = {}) {
  const files = new Map<string, Buffer>()
  const put = (name: string, value: unknown) => files.set(name, Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)))
  put('manifest.json', {
    schemaVersion: 2,
    minLauncherVersion: '3.0.0',
    id,
    version: '1.0.0',
    name: '测试数据骇客',
    author: 'KevinLauncher',
    license: 'MIT',
    capabilities: ['hud', 'parameters', 'modules'],
    ...extra
  })
  put('hud/skin.json', {shape: 'native', radius: 0, cut: 0, rim: 0, direction: 'right', edge: 'top'})
  put('hud/rain.css', '.facet { opacity: .5 }')
  put('hud/glow.css', '.facet { opacity: .8 }')
  put('parameters.json', {
    parameters: [
      {
        scope: 'hud', id: 'pattern', name: 'HUD 图案', kind: 'enum', default: 'rain',
        options: [{value: 'rain', label: '码雨'}, {value: 'glow', label: '发光条'}],
        bindings: [{to: 'hud', property: 'css', values: {rain: 'hud/rain.css', glow: 'hud/glow.css'}}]
      },
      {
        scope: 'hud', id: 'direction', name: '码雨方向', kind: 'enum', default: 'right',
        options: [{value: 'right', label: '向右'}, {value: 'left', label: '向左'}],
        bindings: [{to: 'hud', property: 'direction'}]
      },
      {
        scope: 'hud', id: 'edge', name: '发光位置', kind: 'enum', default: 'top',
        options: [{value: 'top', label: '上边'}, {value: 'right', label: '右边'},
          {value: 'bottom', label: '下边'}, {value: 'left', label: '左边'}],
        bindings: [{to: 'hud', property: 'edge'}]
      }
    ]
  })
  put('modules/receiver.json', {
    name: '数据骇客 HUD',
    extension: {
      slot: 'hud.skin',
      entry: {label: '数据骇客 HUD 皮肤', control: 'switch', action: 'toggleSkin', ...(variants !== undefined && {variants})},
      settings: {parameters: 'hud'},
      render: {recipe: 'hud/skin.json'}
    }
  })
  return compileTheme(files, '3.1.0')
}

function setup(pack: ReturnType<typeof fixture>, modules = emptyModuleData()) {
  updateHudTheme({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, modules)
  return hudSkinExtensions({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, modules)
}

function config(params?: Record<string, string>): KevinHudConfig {
  return normalizeKevinHudConfig({
    ...DEFAULT_KEVIN_HUD,
    skin: id,
    ...(params && {skinSettings: {[id]: {params}}})
  })
}

afterEach(() => updateHudTheme({packs: [], safe: false}))

describe('one per-application HUD skin dropdown', () => {
  it('lists the default plus every authored mode and applies its HUD params without touching other fields', () => {
    const pack = fixture([
      {label: '码雨', params: {pattern: 'rain'}},
      {label: '发光条', params: {pattern: 'glow'}}
    ])
    const skins = setup(pack)
    const choices = hudSkinChoices(skins)
    expect(choices.map(choice => choice.label)).toEqual(['默认皮肤', '测试数据骇客 · 码雨', '测试数据骇客 · 发光条'])
    const glow = choices[2]
    const next = applyHudSkinChoice({...config(), enabled: false, width: 712}, glow)
    expect(next.skin).toBe(id)
    expect(next.enabled).toBe(false)
    expect(next.width).toBe(712)
    expect(next.skinSettings?.[id]?.params).toMatchObject({pattern: 'glow'})
    expect(hudSkinSelection(normalizeKevinHudConfig(next), skins).choice.value).toBe(glow.value)
    expect(hudSkinSelection(config(), skins, {[id + '/hud/pattern']:'glow'}).choice.value).toBe(glow.value)
  })

  it('keeps an old valid pack selection, maps retired params to the authored default, and keeps a removed skin unavailable', () => {
    const pack = fixture([
      {label: '码雨', params: {pattern: 'rain'}},
      {label: '发光条', params: {pattern: 'glow'}}
    ])
    const skins = setup(pack)
    expect(hudSkinSelection(config({pattern: 'rain'}), skins).choice.value).toBe(id + '#0')
    // `ribbon` was the old default. It is not rewritten, but resolves to rain.
    const old = config({pattern: 'ribbon'})
    expect(hudSkinSelection(old, skins).choice.value).toBe(id + '#0')
    expect(old.skinSettings?.[id]?.params?.pattern).toBe('ribbon')
    const unavailable = hudSkinSelection(config({pattern: 'rain'}), [])
    expect(unavailable.unavailable).toBe(id)
    expect(unavailable.choice.unavailable).toBe(true)
    expect(applyHudSkinChoice(config(), unavailable.choice).skin).toBe(id)
  })

  it('keeps availability on the extension master switch and restores the old selection when re-enabled', () => {
    const pack = fixture([{label: '码雨', params: {pattern: 'rain'}}])
    const modules = emptyModuleData()
    modules.disabledPacks = [id]
    expect(hudSkinExtensions({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, modules)).toEqual([])
    const old = config({pattern: 'rain'})
    expect(hudSkinSelection(old, []).unavailable).toBe(id)
    modules.disabledPacks = []
    const skins = hudSkinExtensions({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, modules)
    expect(hudSkinSelection(old, skins).choice.value).toBe(id + '#0')
    expect(hudSkinExtensions({packs: [pack], safe: true}, modules)).toEqual([])
  })

  it('rejects a variant that references an undeclared or invalid HUD parameter', () => {
    expect(() => fixture([{label: '坏', params: {missing: 'x'}}])).toThrow('HUD 参数')
    expect(() => fixture([{label: '坏', params: {pattern: 'missing'}}])).toThrow('HUD 参数')
  })

  it('supports third-party skins without variants and ignores a stale per-skin module switch', () => {
    const pack = fixture(undefined)
    const modules = emptyModuleData()
    modules.instances[id + '/receiver'] = {enabled: false}
    const skins = setup(pack, modules)
    expect(skins).toHaveLength(1)
    expect(hudSkinChoices(skins).map(choice => choice.label)).toEqual(['默认皮肤', '数据骇客 HUD 皮肤'])
    expect(hudSkinSelection(config(), skins).choice.value).toBe(id)
    const themed = themedHudFrame({
      config: config(), phase: 'monitor', appName: '测试', iconUrl: null, fontFamily: null,
      nativeBrand: '#E7395C', values: {}
    } as KevinHudFrame)
    expect(themed.themeSkin).toMatchObject({accent: '#E7395C', direction: 'right', edge: 'top'})
  })

  it('shows the selected edge only and preserves the app theme colour when the skin has no authored colour', () => {
    const pack = fixture([
      {label: '码雨', params: {pattern: 'rain'}},
      {label: '发光条', params: {pattern: 'glow'}}
    ])
    setup(pack)
    const glow = normalizeKevinHudConfig({
      ...DEFAULT_KEVIN_HUD,
      skin: id,
      skinSettings: {[id]: {params: {pattern: 'glow', edge: 'left'}}}
    })
    const themed = themedHudFrame({
      config: glow, phase: 'monitor', appName: '测试', iconUrl: null, fontFamily: null,
      nativeBrand: '#37CCA2', values: {}
    } as KevinHudFrame)
    expect(themed.themeSkin).toMatchObject({
      accent: '#37CCA2', edge: 'left', direction: 'right', rim: 0, cssPath: 'hud/glow.css'
    })
    expect(themed.config.skinSettings?.[id]?.params).toMatchObject({pattern: 'glow', edge: 'left'})
  })
})
