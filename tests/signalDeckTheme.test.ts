import {readFileSync, readdirSync} from 'node:fs'
import {join, relative, resolve} from 'node:path'
import {createElement, type FunctionComponent} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {unzipSync} from 'fflate'
import {describe, expect, it} from 'vitest'
import {compileTheme} from '../src/main/services/themePackage'
import {scopedThemeCss} from '../src/main/services/themeSanitize'
import {compileThemeParameters, boundThemeValues, validAppParameterValues} from '../src/shared/themeParameters'
import {resolvePackPalette} from '../src/renderer/src/theme/paletteTokens'
import {EMPTY_THEME_CHOICE} from '../src/shared/themePack'
import {DEFAULT_KEVIN_HUD, type KevinHudFrame} from '../src/shared/kevinHud'
import {hudSkinExtensions} from '../src/shared/hudSkinExtensions'
import {emptyModuleData} from '../src/shared/themeModules'
import {themedHudFrame, updateHudTheme} from '../src/main/services/themeHudSkin'
import {KevinHudOverlay, type KevinHudOverlayProps} from '../src/renderer/src/components/KevinHudOverlay'
import {SPECIAL_AREAS} from '../src/shared/specialTheme'
import {screenPassShaders} from '../src/renderer/src/theme/screenPass'
import {canonicalPackEntry, isPackText} from '../theme-sdk/pack-entries.mjs'

const id = 'creators.signal-deck'
const source = resolve('theme-sdk',id)
const entries = unzipSync(readFileSync(source + '.kltheme'))
const files = new Map(Object.entries(entries).map(([name, value]) => [name, Buffer.from(value)]))
const pack = compileTheme(files, '3.1.4-beta.2')
const sourceNames = readdirSync(source,{recursive:true,withFileTypes:true})
  .filter(entry => entry.isFile())
  .map(entry => relative(source,join(entry.parentPath,entry.name)).replaceAll('\\','/'))

describe('signal deck package', () => {
  it('ships the official archive and its editable sources in the downloadable SDK', () => {
    const sdk = unzipSync(readFileSync(resolve('theme-sdk', 'KevinLauncher-Theme-SDK.zip')))
    expect(Buffer.from(sdk[id + '.kltheme']).equals(readFileSync(source + '.kltheme'))).toBe(true)
    for (const [name, bytes] of files) {
      expect(Buffer.from(sdk[id + '/' + name]).equals(bytes), name).toBe(true)
    }
  })
  it('requires the first compatible local beta and accepts its subsequent stable version', () => {
    const minLauncherVersion = JSON.parse(files.get('manifest.json')!.toString()).minLauncherVersion
    expect(minLauncherVersion).toBe('3.1.4-beta.2')
    expect(() => compileTheme(files,'3.1.4-beta.1')).toThrow()
    for (const version of [minLauncherVersion,'3.1.4'])
      expect(compileTheme(files,version).warnings).toEqual([])
  })
  it('ships all sources byte-for-byte, without materials, with one independent HUD module', () => {
    expect([...files.keys()].sort()).toEqual(sourceNames.sort())
    for (const name of sourceNames)
      expect(files.get(name)!.equals(canonicalPackEntry(name, readFileSync(join(source,name)))), name).toBe(true)
    for (const name of sourceNames.filter(isPackText)) expect(files.get(name)!.toString('utf8'), name).not.toContain('\r')
    expect(pack.warnings).toEqual([])
    expect(pack.manifest).toMatchObject({id, name:'数据骇客', version:'2.1.1'})
    expect(pack.manifest.preview).toBe('assets/cover.svg')
    expect(pack.svg[pack.manifest.preview!]).toContain('viewBox="0 0 720 240"')
    expect(pack.assetNames).toContain('preview.png')
    expect(pack.materials).toEqual({})
    expect(pack.manifest.capabilities).not.toContain('materials')
    expect(pack.manifest.works).not.toContain('materials')
    expect(pack.click?.tintSvg).toBeUndefined()
    expect(pack.hold?.tintSvg).toBeUndefined()
    expect(hudSkinExtensions({packs:[pack],safe:false,choice:EMPTY_THEME_CHOICE},emptyModuleData())).toHaveLength(1)
    expect(pack.hud).toMatchObject({radius:0,rim:0,shimmer:false,ripple:false,css:'hud/rain.css',glyphFlow:'rain',direction:'right',edge:'top'})
    expect(pack.hud?.color).toBeUndefined()
    expect(pack.hud?.facets).toBeUndefined()
    expect(pack.hud?.opticalStyle).toBeUndefined()
    expect(pack.hud?.standardControls).toEqual([])
  })
  it('follows the active app theme colour without a separate editable ink parameter', () => {
    expect(pack.parameters.some(parameter => parameter.id === 'ink')).toBe(false)
    const retired = {[id+'/theme/ink']:'#E7395C',[id+'/hud/ink']:'#E7395C'}
    expect(validAppParameterValues([pack],retired)).toEqual({})
    expect(boundThemeValues(pack,'theme','area',retired).color).toBeUndefined()
    expect(boundThemeValues(pack,'theme','effect',retired).color).toBeUndefined()
    expect(boundThemeValues(pack,'theme','uniform',retired).u_custom_ink).toBeUndefined()
    expect(boundThemeValues(pack,'hud','hud',retired).color).toBeUndefined()
    const native = {getPropertyValue:(name:string)=>name==='--brand'?'#E7395C':'#ffffff'} as CSSStyleDeclaration
    const app = resolvePackPalette(pack,native,true,false,retired)
    expect(app.properties['--brand']).toBeUndefined()
    expect(app.colors.brand).toBe('#E7395C')
  })
  it('declares one shared-foreground rain gesture for tap, hold and release', () => {
    expect(pack.click).toMatchObject({kind:'glyphs',glyphPaint:'rain',glyphLayout:'rain'})
    expect(pack.hold).toMatchObject({kind:'glyphs',glyphPaint:'rain',glyphLayout:'rain',releaseLayout:'rain'})
    for (const patch of [{alphabet:'0'},{alphabet:'00'},{alphabet:'a#'},{glyphLength:1000},{glyphStepMs:0},{glyphLayout:'fake'},{releaseLayout:'fake'},{glyphPaint:'fake'}]) {
      const modified = new Map(files)
      modified.set('effects/click.json',Buffer.from(JSON.stringify({kind:'glyphs',...patch})))
      expect(()=>compileTheme(modified,'3.1.4-beta.2')).toThrow()
    }
  })
  it('uses the shared rain sweep for page and launch and keeps screenPass for other packages', () => {
    expect(pack.pageTransition).toEqual({sweepMs:520,runtime:'rain-sweep',direction:'right'})
    expect(pack.launchTransition).toEqual({sweepMs:1150,runtime:'rain-sweep',direction:'down'})
    expect(pack.pageTransition?.shader).toBeUndefined()
    expect(pack.launchTransition?.screenPass).toBeUndefined()
    // Page direction is launcher-wide; launch direction is per application.
    expect(pack.parameters.filter(parameter => parameter.id === 'direction' && parameter.scope.startsWith('transition.')).map(parameter => ({
      scope: parameter.scope,
      default: parameter.default,
      storageScope: parameter.storageScope,
      options: parameter.options?.map(option => option.value),
      binding: parameter.bindings
    }))).toEqual([
      {
        scope:'transition.page', default:'right', storageScope:'launcher',
        options:['right','left','up','down'],
        binding:[{to:'effect',property:'direction'}]
      },
      {
        scope:'transition.launch', default:'down', storageScope:'app',
        options:['right','left','up','down'],
        binding:[{to:'effect',property:'direction'}]
      }
    ])
    // The host-owned screen passes are still available to third-party packages.
    expect(screenPassShaders.rain).toContain('surface=1.02-1.12')
    expect(screenPassShaders.rain).toContain('smoothstep(surface-.02,surface+.02,uv.y)')
  })
  it('covers page.home plus all 28 mix areas with square corners and no font takeover', () => {
    expect(SPECIAL_AREAS.map(area => area.id).filter(key => !pack.areas[key])).toEqual([])
    expect(pack.areas['page.home']).toBeDefined()
    for (const [area, recipe] of Object.entries(pack.areas)) {
      expect(recipe.radius, area).toBe(0)
      expect(recipe.cut, area).toBe(0)
      expect(recipe.textStyle, area).toBeUndefined()
      expect(recipe.numberStyle, area).toBeUndefined()
      expect(recipe.iconStyle, area).toBeUndefined()
      expect(recipe.shimmer, area).toBe(false)
      expect(recipe.ripple, area).toBe(false)
      expect(recipe.opticalStyle, area).toBe('filament')
      expect(recipe.css === undefined || pack.css[recipe.css], area).toBeTruthy()
    }
    expect(pack.areas.navSelected).toMatchObject({css:'areas/rail.css',rim:1,treatment:'rail'})
    expect(pack.areas.launchButton).toMatchObject({css:'areas/action.css',treatment:'lit'})
    expect(pack.areas.dropdowns).toMatchObject({css:'areas/panel.css',treatment:'thin'})
    expect(pack.areas.slider).toMatchObject({treatment:'square',radius:0})
    expect(pack.areas.switch).toMatchObject({treatment:'square',radius:0})
  })
  it('keeps the legacy variant and ink keys out of the package and ignores old saved values', () => {
    expect(pack.parameters.some(parameter => parameter.id === 'variant')).toBe(false)
    expect(pack.parameters.some(parameter => parameter.id === 'ink')).toBe(false)
    const retired = {[id+'/theme/variant']:'scope',[id+'/theme/ink']:'#E7395C',[id+'/hud/ink']:'#00BB00'}
    expect(validAppParameterValues([pack],retired)).toEqual({})
    expect(boundThemeValues(pack,'theme','area',retired).color).toBeUndefined()
    expect(boundThemeValues(pack,'hud','hud',retired).color).toBeUndefined()
    expect(boundThemeValues(pack,'hud','hud',retired).css).toBe('hud/rain.css')
  })
  it('offers an app-scoped rain/glow HUD choice with horizontal rain as default', () => {
    const pattern = pack.parameters.find(parameter => parameter.scope === 'hud' && parameter.id === 'pattern')!
    expect(pattern).toMatchObject({
      kind:'enum', default:'rain', storageScope:'app',
      options:[
        {value:'rain',label:'码雨'},
        {value:'glow',label:'发光条'}
      ],
      bindings:[{to:'hud',property:'css',values:{rain:'hud/rain.css',glow:'hud/glow.css'}},
        {to:'hud',property:'decoration',values:{rain:'rain',glow:'edge-glow'}}]
    })
    expect(boundThemeValues(pack,'hud','hud',{}).css).toBe('hud/rain.css')
    expect(boundThemeValues(pack,'hud','hud',{[id+'/hud/pattern']:'glow'}).css).toBe('hud/glow.css')
    expect(pack.css['hud/glow.css']).toBeDefined()
    expect(pack.css['hud/rain.css']).toBeDefined()
    expect(pack.assetNames).not.toContain('assets/signal-rain.svg')
    expect(pack.css['hud/rain.css']).not.toContain('mask-image')
    expect(pack.css['hud/rain.css']).not.toContain('signal-rain.svg')
    expect(pack.css['hud/rain.css']).toContain('opacity: 0')
    expect(pack.css['hud/glow.css']).toContain('linear-gradient')
    for (const path of ['hud/glow.css','hud/rain.css']) {
      expect(pack.css[path], path).not.toMatch(/@keyframes|\banimation\b|\bfont-family\s*:|\bfont-size\s*:/)
      expect(pack.css[path], path).not.toMatch(/border-radius\s*:\s*(?!0)[^;]+/)
    }
    const direction = pack.parameters.find(parameter => parameter.scope === 'hud' && parameter.id === 'direction')!
    const edge = pack.parameters.find(parameter => parameter.scope === 'hud' && parameter.id === 'edge')!
    expect(direction.options?.map(option => option.value)).toEqual(['right','left'])
    expect(edge.options?.map(option => option.value)).toEqual(['top','right','bottom','left'])
    expect(boundThemeValues(pack,'hud','hud',{[id+'/hud/direction']:'left'}).direction).toBe('left')
    expect(boundThemeValues(pack,'hud','hud',{[id+'/hud/edge']:'bottom'}).edge).toBe('bottom')
  })
  it('renders the selected HUD mode, direction and edge without changing square geometry or metrics', () => {
    updateHudTheme({
      packs:[pack],
      safe:false,
      choice:{...EMPTY_THEME_CHOICE,global:id}
    },emptyModuleData())
    const frame = (params?: Record<string, string>, nativeBrand = '#17468C'): KevinHudFrame => ({
      config:{
        ...DEFAULT_KEVIN_HUD,
        skin:id,
        ...(params && {skinSettings:{[id]:{params}}})
      },
      phase:'monitor',appName:'应用',iconUrl:null,fontFamily:null,appGlass:null,values:{},nativeBrand
    })
    const rainFrame = themedHudFrame(frame({pattern:'rain',direction:'left'}))
    const glowFrame = themedHudFrame(frame({pattern:'glow',edge:'right'},'#E7395C'))
    const rain = rainFrame.themeSkin!
    const glow = glowFrame.themeSkin!
    expect(rain.cssPath).toBe('hud/rain.css')
    expect(rain.direction).toBe('left')
    expect(glow.cssPath).toBe('hud/glow.css')
    expect(glow.edge).toBe('right')
    expect(glow.accent).toBe('#E7395C')
    for (const skin of [rain,glow]) {
      expect(skin.radius).toBe(0)
      expect(skin.rim).toBe(0)
      expect(skin.facets).toBeUndefined()
    }
    const html = renderToStaticMarkup(
      createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, {frame: rainFrame})
    )
    expect(html).toContain('data-pack-css="hud/rain.css"')
    expect(html).toContain('data-pack-direction="left"')
    expect(html).toContain('data-pack-glyph-flow="rain"')
    expect(html).toContain('data-theme-pkg="'+id+'"')
    expect(html).toContain('data-kl-hud-rain="true"')
    expect(html).toContain('data-direction="left"')
    expect(html).not.toContain('mask-image')
    const glowHtml = renderToStaticMarkup(
      createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, {frame: glowFrame})
    )
    expect(glowHtml).toContain('data-pack-css="hud/glow.css"')
    expect(glowHtml).toContain('data-pack-edge="right"')
    const hudCss = readFileSync('src/renderer/src/theme/hudPackSkins.css','utf8')
    expect(hudCss).toContain("data-pack-glyph-flow='rain'")
    expect(hudCss).toContain('.khud-rain')
    expect(hudCss).toContain("data-pack-decoration='edge-glow'")
    expect(hudCss).toContain("[data-pack-edge='right']")
    expect(hudCss).toContain("[data-pack-edge='bottom']")
    expect(hudCss).toContain("[data-pack-edge='left']")
  })
  it('keeps only a fixed slow rain ambience and does not ship a waveform', () => {
    expect(pack.ambience).toMatchObject({
      kind:'digital',field:'drops',signalField:'filament',color:'#17468C',
      mouse:false,spotlight:false,accumulation:'off',thickness:0,density:30
    })
    expect(pack.parameters.some(parameter => parameter.scope === 'ambience.carrier')).toBe(false)
    const field = readFileSync('src/renderer/src/theme/signalField.ts','utf8')
    expect(field).not.toContain('paintRibbonBundle')
    expect(field).not.toContain('ribbonPoint')
  })
  it('publishes only decoration CSS with no font or rounding and rejects invalid storage scopes', () => {
    for (const [path, css] of Object.entries(pack.css)) {
      expect(css, path).not.toContain('font-family')
      expect(css, path).not.toContain('font-size')
      expect(css, path).not.toMatch(/border-radius\s*:\s*(?!0)[^;]+/)
      expect(css, path).toContain('[data-theme-pkg="'+id+'"]')
      expect(css, path).not.toMatch(/body|\.games-|\.rail-item|\.select-option|\.kevin-hud/)
    }
    const warnings: string[] = []
    expect(scopedThemeCss('.rim { opacity:.7 } .surface { font-family:x }',id,new Set(),warnings.push.bind(warnings))).not.toContain('font-family')
    expect(warnings.length).toBeGreaterThan(0)
    const scope = {parameters:[{scope:'theme',id:'ink',name:'颜色',kind:'color',default:'#17468C',
      storageScope:'library',bindings:[]}]}
    expect(()=>compileThemeParameters(scope,new Set())).toThrow('存储作用域')
    expect(compileThemeParameters({...scope,parameters:[{...scope.parameters[0],storageScope:'app'}]},new Set())[0])
      .toMatchObject({storageScope:'app'})
  })
  it('keeps game-bar and HUD motion scoped, pausable and reduced-motion aware', () => {
    const gameBar = readFileSync('src/renderer/src/theme/gamesBarSignal.ts','utf8')
    expect(gameBar).toContain("className = 'kl-weather-games'")
    expect(gameBar).toContain("'(prefers-reduced-motion: reduce)'")
    expect(gameBar).toContain("data-visual-paused")
    expect(gameBar).toContain('matches(GAME_BAR)')
    expect(gameBar).toContain("'.games-wrap[data-kl-area=\"gamesBar\"]'")
    const hudCss = readFileSync('src/renderer/src/theme/hudPackSkins.css','utf8')
    expect(hudCss).toContain("[data-pack-glyph-flow='rain']")
    expect(hudCss).toContain('.khud-rain')
    expect(hudCss).not.toContain('kh-signal-code-rain')
    expect(hudCss).not.toContain('mask-position')
    expect(hudCss).toContain('border-radius: 0 !important')
    expect(hudCss).not.toContain("[data-pack-css='hud/ribbon.css']")
    const hudRain = readFileSync('src/renderer/src/components/HudRainCanvas.tsx','utf8')
    expect(hudRain).toContain("'(prefers-reduced-motion: reduce)'")
    expect(hudRain).toContain('data-visual-paused')
    expect(hudRain).toContain('IntersectionObserver')
    expect(hudRain).toContain('createRainField')
    const optics = readFileSync('src/renderer/src/theme/signalOptics.css','utf8')
    expect(optics).toContain("[data-kl-area='navSelected']")
    expect(optics).toContain('inset 2px 0 0')
    expect(pack.areas['page.home'].ornament).toBe('hidden')
    expect(pack.areas.gamesBar.ornament).toBe('hidden')
    expect(optics).toContain("data-kl-ornament='hidden'")
    expect(optics).not.toMatch(/font-family\s*:/)
    expect(optics).not.toMatch(/font-size\s*:/)
    expect(optics).not.toMatch(/kl-hack-sweep|kl-packet-orbit|kl-fiber-flow/)
  })
})
