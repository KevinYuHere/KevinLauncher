import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { themedHudFrame, updateHudTheme } from '../src/main/services/themeHudSkin'
import { DEFAULT_KEVIN_HUD, type KevinHudFrame } from '../src/shared/kevinHud'
import { EMPTY_THEME_CHOICE, type ThemePack, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { resolveSceneAtmosphere } from '../src/shared/sceneAtmosphere'
import { KevinHudOverlay, type KevinHudOverlayProps } from '../src/renderer/src/components/KevinHudOverlay'
import { advanceHudHandover, createHudHandoverState } from '../src/renderer/src/components/hudHandover'
import { usesHudRainSweep } from '../src/renderer/src/components/hudSweep'
import { gamesBarSignal } from '../src/renderer/src/theme/gamesBarSignal'
import { resolveSceneAtmosphereColor } from '../src/renderer/src/theme/sceneAtmosphereMount'

const id = 'studio.aurora'
const version = '3.1.4-beta.2'
const manifest = {id, name: '极光站', author: '测试', license: 'MIT', schemaVersion: 2,
  version: '1.0.0', minLauncherVersion: version, capabilities: ['areas','hud','ambience'], accentSource: 'app'}
function pack(changes: Record<string, unknown> = {}) {
  const entries = {
    'manifest.json': manifest,
    'areas/targets.json': {targets: {launchButton: {hoverMotion: 'rain'}, gamesBar: {toggleMotion: 'rain-sweep'}}},
    'hud/skin.json': {visibilityMotion: 'rain-sweep', handoverMotion: 'fade', cornerStyle: 'square',
      phases: {announce: {css:'hud/intro.css', decoration:'rain'}, monitor: {css:'hud/bank.css', decoration:'edge-glow'}}},
    'ambience/light.json': {kind: 'digital', color: '#002244', density: 22},
    'hud/intro.css': '.surface {opacity: .25}',
    'hud/bank.css': '.surface {opacity: .75}',
    ...changes
  }
  return compileTheme(new Map(Object.entries(entries).map(([path, data]) => [
    path, Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))
  ])), version)
}
const state = (packs: ThemePack[], disabled: string[] = [], safe = false): ThemeRegistrySnapshot => ({
  packs, safe, warnings: [], choice: {...EMPTY_THEME_CHOICE, global:id, disabled}
})
const frame = (phase: KevinHudFrame['phase']): KevinHudFrame => ({
  phase, config: {...DEFAULT_KEVIN_HUD, skin: id}, values: {cpu:'50%'}, appName:'星图', iconUrl:null,
  fontFamily:null, appGlass:null, nativeBrand:'#F48A26'
})
afterEach(() => updateHudTheme(state([])))

describe('third-party visual declarations', () => {
  it('mounts independent announcement and monitor artwork with the skin’s declared motion', () => {
    updateHudTheme(state([pack()]))
    const announce = themedHudFrame(frame('announce'))
    const monitor = themedHudFrame(frame('monitor'))
    expect(announce.themeSkin).toMatchObject({id, accent:'#F48A26', rainDensity:22, handoverMotion:'fade'})
    expect(usesHudRainSweep(announce.themeSkin)).toBe(true)
    const overlay: FunctionComponent<KevinHudOverlayProps> = KevinHudOverlay
    const intro = renderToStaticMarkup(createElement(overlay, {frame:announce}))
    const bank = renderToStaticMarkup(createElement(overlay, {frame:monitor}))
    expect(intro).toContain('data-pack-css="hud/intro.css"')
    expect(intro).toContain('data-kl-hud-rain="true"')
    expect(intro).not.toContain('hud/bank.css')
    expect(bank).toContain('data-pack-decoration="edge-glow"')
    expect(bank).toContain('data-pack-css="hud/bank.css"')
    expect(bank).not.toContain('data-kl-hud-rain')
  })

  it('honors each content handover setting only on the real phase change', () => {
    const initial = {...createHudHandoverState(), phase: 'announce' as const}
    const event = {phase:'monitor' as const, token:1, session:0, reducedMotion:false}
    expect(advanceHudHandover(initial, {...event, motion:'none'}).run).toBeNull()
    expect(advanceHudHandover(initial, {...event, motion:'fade', skinDirection:'left'}).run?.direction).toBe('center')
    expect(advanceHudHandover(initial, {...event, motion:'wipe'}).run?.direction).toBe('right')
    expect(advanceHudHandover(initial, {...event, motion:'wipe', reducedMotion:true}).run).toBeNull()
  })

  it('takes the live app accent for the selected digital scene and the independently selected game bar', () => {
    const visual = pack()
    const registry = state([visual])
    const scene = resolveSceneAtmosphere(registry, id)
    for (const ink of ['#E7395C', '#00AA55']) {
      expect(resolveSceneAtmosphereColor(scene, ink, null)).toBe(ink)
      expect(gamesBarSignal(registry, ['gamesBar'], ink)).toMatchObject({color:ink, density:22})
    }
    expect(resolveSceneAtmosphereColor(scene, 'invalid', '#112233')).toBe('#112233')
    for (const unavailable of [state([visual], [id]), state([visual], [], true)]) {
      expect(gamesBarSignal(unavailable)).toBeUndefined()
      expect(resolveSceneAtmosphere(unavailable, id).id).toBe('none')
      updateHudTheme(unavailable)
      expect(themedHudFrame(frame('monitor')).themeSkin).toBeUndefined()
    }
  })

  it('keeps legacy rain decoupled from sweeps and edge lighting, including matching filenames', () => {
    const legacy = pack({'manifest.json': {...manifest, accentSource:undefined},
      'areas/targets.json': {targets:{gamesBar:{toggleMotion:'none'}}},
      'hud/skin.json': {glyphFlow:'rain', css:'hud/glow.css'},
      'hud/glow.css': '.facet {opacity: .5}'})
    const registry = state([legacy])
    updateHudTheme(registry)
    const skin = themedHudFrame(frame('announce')).themeSkin
    expect(skin?.decoration).toBe('rain')
    expect(usesHudRainSweep(skin)).toBe(false)
    expect(gamesBarSignal(registry)).toBeUndefined()
    expect(resolveSceneAtmosphereColor(resolveSceneAtmosphere(registry,id), '#112233', null)).toBeUndefined()
  })

  it('keeps implicit game-bar sweeps on old packages and requires an explicit area on new ones', () => {
    const declarations = {'ambience/light.json': {kind:'digital', signalField:'prism'}, 'areas/targets.json': {targets:{}}}
    const old = pack({...declarations, 'manifest.json': {...manifest, minLauncherVersion:'3.1.3'}})
    expect(gamesBarSignal(state([old]))?.signalField).toBe('prism')
    expect(gamesBarSignal(state([pack(declarations)]))).toBeUndefined()
  })

  it.each([
    ['manifest.json', {...manifest, accentSource:'global-css'}],
    ['areas/targets.json', {targets:{cards:{hoverMotion:'rain'}}}],
    ['areas/targets.json', {targets:{launchButton:{toggleMotion:'rain-sweep'}}}],
    ['areas/targets.json', {targets:{gamesBar:{toggleMotion:'script'}}}],
    ['hud/skin.json', {visibilityMotion:'async-script'}],
    ['hud/skin.json', {phases:{exit:{}}}],
    ['hud/skin.json', {phases:{announce:{decoration:'custom-worker'}}}],
    ['hud/skin.json', {phases:{monitor:{css:'hud/missing.css'}}}],
    ['hud/skin.json', {phases:{monitor:{svg:'https://example.invalid/sprite.svg'}}}]
  ])('rejects invalid or unavailable declarations in %s', (file, value) => {
    expect(() => pack({[file]:value})).toThrow()
  })
})
