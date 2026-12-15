import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { themedHudFrame, updateHudTheme } from '../src/main/services/themeHudSkin'
import {
  compileThemeParameters,
  effectiveThemeAmbience,
  nativeThemeParameters
} from '../src/shared/themeParameters'
import {
  EMPTY_THEME_CHOICE,
  themeParameterKey,
  type ThemePack,
  type ThemeRegistrySnapshot
} from '../src/shared/themePack'
import { DEFAULT_KEVIN_HUD, type KevinHudFrame } from '../src/shared/kevinHud'
import { emptyModuleData } from '../src/shared/themeModules'
import { gamesBarSignal } from '../src/renderer/src/theme/gamesBarSignal'
import { resolvePackPalette } from '../src/renderer/src/theme/paletteTokens'
import ThemeParameterSettings, { PackParameterSections } from '../src/renderer/src/components/ThemeParameterSettings'

const signalId = 'creators.signal-deck'
const source = resolve('theme-sdk', signalId)

function sourceFiles(folder = source): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = relative(source, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
    files.set(path, readFileSync(join(entry.parentPath, entry.name)))
  }
  return files
}

const signal = compileTheme(sourceFiles(), '3.1.4-beta.2')

describe('Signal Deck colour ownership', () => {
  it('no longer publishes an editable signal colour', () => {
    expect(signal.parameters.some(parameter => parameter.scope === 'theme' && parameter.id === 'ink')).toBe(false)
    const old = { [themeParameterKey(signalId, 'theme', 'ink')]: '#CA512B' }
    const effective = nativeThemeParameters([signal], {}, '#E7395C', old)
    expect(effective[themeParameterKey(signalId, 'theme', 'ink')]).toBeUndefined()
    expect(signal.areas['page.home'].color).toBeUndefined()
    // The package keeps its authored no-app fallback; the live scene layer
    // follows the active app colour separately (covered by sceneAtmosphere).
    expect(signal.ambience?.color).toBe('#17468C')
  })

  it('keeps the extension palette out of the app brand while retaining the global fallback', () => {
    const native = {
      getPropertyValue: (name: string) => (name === '--brand' ? '#E7395C' : '#ffffff')
    } as CSSStyleDeclaration
    const app = resolvePackPalette(signal, native, true, false)
    expect(app.properties['--brand']).toBeUndefined()
    expect(app.colors.brand).toBe('#E7395C')
    // The runtime passes the app colour explicitly, so an effect that runs
    // before `applyTheme` cannot paint the old brand into areas.
    const beforeApply = resolvePackPalette(signal, native, true, false, {}, '#C2185B')
    expect(beforeApply.colors.brand).toBe('#C2185B')
    const global = resolvePackPalette(signal, native, false, false)
    expect(global.properties['--brand']).toBe('#17468C')
    expect(global.colors.brand).toBe('#17468C')
  })

  it('leaves a package that publishes its own palette brand parameter in control', () => {
    // Compile a real test manifest instead of asserting a hand-written partial
    // object as ThemePack, so the fixture carries every field the compiler owns.
    const authored = compileTheme(new Map<string, Buffer>([
      ['manifest.json', Buffer.from(JSON.stringify({
        schemaVersion: 2,
        minLauncherVersion: '3.1.0',
        id: 'test.authored',
        version: '1.0.0',
        name: '作者色板',
        author: '测试',
        license: 'MIT',
        capabilities: ['parameters']
      }))],
      ['tokens.json', Buffer.from(JSON.stringify({
        light: { brand: '#7ED8FF' },
        dark: { brand: '#7ED8FF' }
      }))],
      ['parameters.json', Buffer.from(JSON.stringify({
        parameters: [{
          scope: 'theme', id: 'iceAccent', name: '冰蓝主色', kind: 'color', default: '#7ED8FF',
          bindings: [{ to: 'palette', property: 'brand' }]
        }]
      }))]
    ]), '3.1.0')
    const native = {
      getPropertyValue: (name: string) => (name === '--brand' ? '#E7395C' : '#ffffff')
    } as CSSStyleDeclaration
    const result = resolvePackPalette(authored, native, true, false)
    expect(result.properties['--brand']).toBeUndefined()
    expect(result.colors.brand).toBe('#7ED8FF')
  })

  it('uses the active brand for the game-bar wipe and falls back to it when no colour is authored', () => {
    const state: ThemeRegistrySnapshot = {
      choice: { ...EMPTY_THEME_CHOICE, global: signalId },
      packs: [{ ...signal, source: 'bundled' } as ThemePack],
      safe: false,
      warnings: []
    }
    expect(gamesBarSignal(state, ['gamesBar'], '#E7395C')?.color).toBe('#E7395C')
    const plain = {
      ...signal,
      ambience: { ...signal.ambience!, color: undefined }
    } as ThemePack
    expect(effectiveThemeAmbience(plain, EMPTY_THEME_CHOICE, '#E7395C')?.color).toBe('#E7395C')
  })

  afterEach(() => updateHudTheme({ packs: [], safe: false }))

  it('paints each app HUD with that app colour and ignores an old saved ink value', () => {
    updateHudTheme({
      packs: [{ ...signal, source: 'bundled' } as ThemePack],
      safe: false,
      choice: { ...EMPTY_THEME_CHOICE, global: signalId }
    }, emptyModuleData())
    const frame = (brand: string, appParams?: Record<string, string>): KevinHudFrame => ({
      config: { ...DEFAULT_KEVIN_HUD, skin: signalId },
      nativeBrand: brand,
      appGlass: null,
      appName: '应用',
      iconUrl: null,
      fontFamily: null,
      phase: 'monitor',
      values: {},
      ...(appParams && { appParams })
    })
    const oldInk = { [themeParameterKey(signalId, 'theme', 'ink')]: '#CA512B' }
    expect(themedHudFrame(frame('#E7395C', oldInk)).themeSkin?.accent).toBe('#E7395C')
    expect(themedHudFrame(frame('#00BB00', oldInk)).themeSkin?.accent).toBe('#00BB00')
  })
})

describe('appearance parameter ownership', () => {
  const parameters = compileThemeParameters({
    parameters: [
      {
        scope: 'theme', id: 'appColor', name: '应用色', kind: 'color', default: '#112233',
        storageScope: 'app', bindings: [{ to: 'area', property: 'color' }]
      },
      {
        scope: 'theme', id: 'globalColor', name: '全局色', kind: 'color', default: '#445566',
        bindings: [{ to: 'palette', property: 'brand' }]
      },
      {
        scope: 'hud', id: 'hudGlow', name: 'HUD 光', kind: 'color', default: '#778899',
        bindings: [{ to: 'hud', property: 'color' }]
      }
    ]
  }, new Set())
  const pack = { manifest: { id: 'test.settings', name: '设置测试' }, parameters } as ThemePack

  it('excludes HUD parameters from the generic application parameter section', () => {
    const html = renderToStaticMarkup(createElement(PackParameterSections, {
      pack,
      layer: 'app',
      saved: {},
      app: { id: 'a', themeWorkParams: {} },
      excludeScopes: new Set(['hud']),
      onError: () => {}
    }))
    expect(html).toContain('应用色')
    expect(html).not.toContain('全局色')
    expect(html).not.toContain('HUD 光')
  })

  it('reads cross-layer conditions and surface coordinates without exposing the other layer for editing', () => {
    const scope = 'theme'
    const count = {scope, kind:'number', min:0, max:10, default:1, bindings:[]}
    const work = {...pack, parameters: compileThemeParameters({parameters: [
      {...count, id:'x', name:'应用位置', storageScope:'app'},
      {...count, id:'y', name:'公共位置', control:{kind:'surface',width:100,height:100,layers:[],
        handles:[
          {id:'both',label:'平面位置',x:'x',y:'y'},
          {id:'other',label:'只改应用',x:'x',y:0}
        ]}, visibleWhen:{parameter:'x',equals:4}}
    ]}, new Set())}
    const app = {id:'a', themeWorkParams:{[themeParameterKey(pack.manifest.id, scope, 'x')]:4}}
    const html = renderToStaticMarkup(createElement(PackParameterSections, {
      pack:work, layer:'launcher', saved:{}, app, onError:() => {}
    }))
    expect(html).toContain('公共位置')
    expect(html).not.toContain('应用位置')
    expect(html).toContain('aria-label="平面位置" cx="40" cy="10"')
    expect(html).not.toContain('只改应用')
  })

  it('keeps the shared colour editor inside the drawer inset', () => {
    const html = renderToStaticMarkup(createElement(ThemeParameterSettings, {
      pack,
      scope: 'theme',
      values: {},
      onChange: async () => {}
    }))
    expect(html).toContain('settings-color-panel')
    expect(html).toContain('color-editor')
  })
})
