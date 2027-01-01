import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { themedHudFrame, updateHudTheme } from '../src/main/services/themeHudSkin'
import { KevinHudOverlay, type KevinHudOverlayProps } from '../src/renderer/src/components/KevinHudOverlay'
import { normalizeKevinHudConfig, patchHudSkin, type KevinHudFrame } from '../src/shared/kevinHud'
import { emptyModuleData } from '../src/shared/themeModules'

const id = 'studio.standard-hud'
function skin(standardControls?: unknown, extension?: object) {
  return compileTheme(
    new Map([
      [
        'manifest.json',
        Buffer.from(
          JSON.stringify({
            schemaVersion: 2,
            minLauncherVersion: '3.0.0',
            id,
            version: '1.0.0',
            author: 'KevinLauncher',
            name: '测试皮肤',
            license: 'MIT',
            capabilities: extension ? ['hud', 'modules'] : ['hud']
          })
        )
      ],
      [
        'hud/skin.json',
        Buffer.from(
          JSON.stringify({
            shape: 'crystal',
            color: '#11BBDD',
            cut: 12,
            radius: 3,
            rim: 1,
            standardControls
          })
        )
      ],
      ...(extension ? [['modules/paint.json', Buffer.from(JSON.stringify({name: '海图', extension}))] as [string, Buffer]] : [])
    ]),
    '3.0.0'
  )
}
function frame(config: KevinHudFrame['config']) {
  return themedHudFrame({
    config,
    phase: 'monitor',
    appName: '测试',
    iconUrl: null,
    fontFamily: null
  } as KevinHudFrame)
}

describe('author-selected standard HUD editors', () => {
  it('compiles the author entry and rejects unsupported actions or missing render resources', () => {
    const extension = {slot: 'hud.skin', entry: {label: '海图外观', control: 'button', action: 'toggleSkin'},
      settings: {parameters: 'hud'}, render: {recipe: 'hud/skin.json'}}
    expect(skin([], extension).modules.paint.extension).toEqual(extension)
    expect(() => skin([], {...extension, entry: {...extension.entry, action: 'install'}})).toThrow('换肤入口')
    expect(() => skin([], {...extension, settings: {parameters: 'theme'}})).toThrow('参数作用域')
    expect(() => skin([], {...extension, render: {...extension.render, ambience: 'ambience/missing.json'}})).toThrow('不存在的环境配方')
  })
  it('checks group names and rejects invalid or duplicate controls', () => {
    expect(skin(['border', 'radius']).hud?.standardControls).toEqual(['border', 'radius'])
    expect(skin().hud?.standardControls).toBeUndefined()
    for (const invalid of ['radius', ['opacity'], ['border', 'border'], [false]]) {
      expect(() => skin(invalid)).toThrow('HUD 原生设置组')
    }
  })

  it('uses the authored cut and rim until an explicit per-app skin edit, including default-valued edits', () => {
    const pack = skin(['background', 'radius', 'border'])
    updateHudTheme({ packs: [pack], safe: false })
    const app = normalizeKevinHudConfig({skin: id})
    const original = frame(app)
    expect(original.themeSkin).toMatchObject({ nativeControls: [], cut: 12, rim: 1, radius: 3 })
    const settings = {
      backgroundMode: app.backgroundMode,
      backgroundOpacity: 0.46,
      borderColor: app.borderColor,
      borderWidth: app.borderWidth,
      radius: app.radius,
      gradient: { ...app.gradient, angle: 178 }
    }
    const edited = frame(normalizeKevinHudConfig(patchHudSkin(app, id, settings)))
    expect(edited.config).toMatchObject(settings)
    expect(edited.themeSkin?.nativeControls).toEqual(['background', 'radius', 'border'])
    expect(frame(app).themeSkin?.nativeControls).toEqual([])
    const html = renderToStaticMarkup(
      createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, { frame: edited })
    )
    expect(html).toContain('data-pack-native-background="true"')
    expect(html).toContain('data-pack-native-radius="true"')
    expect(html).toContain('data-pack-native-border="true"')
    expect(html).not.toContain('data-pack-ice-face=')
    expect(html).toContain('--khud-radius:' + app.radius + 'px')
    expect(html).toContain('--kh-skin-rim:' + app.borderWidth + 'px')
    expect(html).toContain('--kh-skin-outline:' + app.borderColor)
    const onlyBackground = skin(['background'])
    updateHudTheme({
      packs: [onlyBackground],
      safe: false
    })
    expect(frame(edited.config).themeSkin?.nativeControls).toEqual(['background'])
    const modules = emptyModuleData()
    // A removed per-skin module switch must no longer hide the contribution.
    modules.instances[id + '/hudSkin'] = {enabled: false}
    updateHudTheme({packs: [onlyBackground], safe: false}, modules)
    expect(frame(edited.config).themeSkin?.nativeControls).toEqual(['background'])
    // The extension master switch still removes the skin and keeps its saved edits.
    modules.disabledPacks = [id]
    updateHudTheme({packs: [onlyBackground], safe: false}, modules)
    expect(frame(edited.config).themeSkin).toBeUndefined()
    expect(edited.config.skinSettings?.[id]?.settings).toMatchObject(settings)
    updateHudTheme({packs: [onlyBackground], safe: false}, emptyModuleData())
    expect(frame(edited.config).themeSkin?.nativeControls).toEqual(['background'])
  })
})
