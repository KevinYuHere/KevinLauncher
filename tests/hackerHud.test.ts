import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { themedHudFrame, updateHudTheme } from '../src/main/services/themeHudSkin'
import { applyHudSkinChoice, hudSkinChoices, hudSkinExtensions } from '../src/shared/hudSkinExtensions'
import { DEFAULT_KEVIN_HUD, normalizeKevinHudConfig, type KevinHudFrame } from '../src/shared/kevinHud'
import { EMPTY_THEME_CHOICE } from '../src/shared/themePack'
import { emptyModuleData } from '../src/shared/themeModules'
import { KevinHudOverlay, type KevinHudOverlayProps } from '../src/renderer/src/components/KevinHudOverlay'
import ThemeParameterSettings from '../src/renderer/src/components/ThemeParameterSettings'

const id = 'creators.signal-deck'
const source = resolve('theme-sdk', id)

function sourceFiles() {
  return new Map(readdirSync(source, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => {
      const name = relative(source, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
      return [name, readFileSync(join(entry.parentPath, entry.name))]
    }))
}

const pack = compileTheme(sourceFiles(), '3.1.4-beta.2')
const skins = () => hudSkinExtensions({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, emptyModuleData())

function frame(config = normalizeKevinHudConfig({...DEFAULT_KEVIN_HUD, skin: id})): KevinHudFrame {
  return {
    config, phase: 'monitor', appName: '游戏', iconUrl: null, fontFamily: null, appGlass: null,
    nativeBrand: '#E7395C', values: {}
  }
}

afterEach(() => updateHudTheme({packs: [], safe: false}))

describe('hacker HUD extension', () => {
  it('contributes rain and glow as modes of one skin, not separate switches', () => {
    expect(pack.hud).toMatchObject({
      shape: 'native', radius: 0, rim: 0, direction: 'right', edge: 'top',
      glyphFlow: 'rain', standardControls: []
    })
    expect(pack.hud?.color).toBeUndefined()
    const hud = pack.parameters.filter(parameter => parameter.scope === 'hud')
    expect(hud.find(parameter => parameter.id === 'ink')).toBeUndefined()
    expect(hud.find(parameter => parameter.id === 'pattern')?.options).toEqual([
      {value: 'rain', label: '码雨'}, {value: 'glow', label: '发光条'}
    ])
    expect(hud.find(parameter => parameter.id === 'direction')?.options?.map(option => option.value))
      .toEqual(['right', 'left'])
    expect(hud.find(parameter => parameter.id === 'edge')?.options?.map(option => option.value))
      .toEqual(['top', 'right', 'bottom', 'left'])
    const receiver = Object.values(pack.modules).find(module => module.extension?.slot === 'hud.skin')!
    expect(receiver.name).toBe('数据骇客 HUD')
    expect(receiver.extension?.entry.label).toBe('数据骇客 HUD 皮肤')
    expect(receiver.extension?.entry.variants).toEqual([
      {label: '码雨', params: {pattern: 'rain'}},
      {label: '发光条', params: {pattern: 'glow'}}
    ])
    expect(hudSkinChoices(skins()).map(choice => choice.label)).toEqual([
      '默认皮肤', '数据骇客 · 码雨', '数据骇客 · 发光条'
    ])
  })

  it('renders horizontal rain in either direction with the app theme colour and no border', () => {
    updateHudTheme({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, emptyModuleData())
    const rain = hudSkinChoices(skins())[1]
    const right = applyHudSkinChoice(normalizeKevinHudConfig({...DEFAULT_KEVIN_HUD}), rain)
    const rightFrame = themedHudFrame(frame(right))
    expect(rightFrame.themeSkin).toMatchObject({
      accent: '#E7395C', direction: 'right', edge: 'top', rim: 0, cssPath: 'hud/rain.css',
      glyphFlow: 'rain'
    })
    expect(rightFrame.themeSkin?.rainDensity).toBe(30)
    const left = normalizeKevinHudConfig({
      ...right,
      skinSettings: {[id]: {params: {pattern: 'rain', direction: 'left'}}}
    })
    expect(themedHudFrame(frame(left)).themeSkin?.direction).toBe('left')
    const html = renderToStaticMarkup(createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, {
      frame: themedHudFrame(frame(left))
    }))
    expect(html).toContain('data-pack-direction="left"')
    expect(html).toContain('data-pack-css="hud/rain.css"')
    expect(html).toContain('data-pack-glyph-flow="rain"')
    expect(html).toContain('data-kl-hud-rain="true"')
    expect(html).toContain('data-direction="left"')
    const css = readFileSync('src/renderer/src/theme/hudPackSkins.css', 'utf8')
    expect(css).toContain(".khud-rain")
    expect(css).toContain("[data-pack-glyph-flow='rain']")
    expect(css).not.toContain('kh-signal-code-rain')
    expect(css).not.toContain('mask-position: 64px 0')
  })

  it('shows only the parameter for the selected mode, even before any value is saved', () => {
    const render = (values: Record<string, string>) => renderToStaticMarkup(createElement(
      ThemeParameterSettings as FunctionComponent<{
        pack: typeof pack
        scope: string
        values: Record<string, string>
        exclude: ReadonlySet<string>
        onChange: () => Promise<void>
      }>,
      {
        pack,
        scope: 'hud',
        values,
        exclude: new Set(['pattern']),
        onChange: async () => undefined
      }
    ))
    const fresh = render({})
    expect(fresh).toContain('码雨方向')
    expect(fresh).not.toContain('发光位置')
    expect(fresh).not.toContain('HUD 皮肤')
    // The retired ribbon value resolves to the rain default, so its direction
    // editor must stay usable instead of hiding both mode-specific rows.
    expect(render({pattern: 'ribbon'})).toContain('码雨方向')
    const glow = render({pattern: 'glow'})
    expect(glow).toContain('发光位置')
    expect(glow).not.toContain('码雨方向')
  })

  it('paints exactly one inward edge light for the selected edge', () => {
    updateHudTheme({packs: [pack], safe: false, choice: EMPTY_THEME_CHOICE}, emptyModuleData())
    const glow = applyHudSkinChoice(normalizeKevinHudConfig({...DEFAULT_KEVIN_HUD}), hudSkinChoices(skins())[2])
    const config = normalizeKevinHudConfig({
      ...glow,
      skinSettings: {[id]: {params: {pattern: 'glow', edge: 'right'}}}
    })
    const themed = themedHudFrame(frame(config))
    expect(themed.themeSkin).toMatchObject({cssPath: 'hud/glow.css', edge: 'right', rim: 0, accent: '#E7395C'})
    const html = renderToStaticMarkup(createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, {
      frame: themed
    }))
    expect(html).toContain('data-pack-edge="right"')
    expect(html).toContain('data-pack-css="hud/glow.css"')
    const css = readFileSync('src/renderer/src/theme/hudPackSkins.css', 'utf8')
    for (const edge of ['right', 'bottom', 'left']) {
      expect(css).toContain(`[data-pack-edge='${edge}']`)
    }
    expect(css).toContain('background-size: 2px 100%, 46% 100%')
    expect(css).toContain('opacity: 0.92')
  })
})
