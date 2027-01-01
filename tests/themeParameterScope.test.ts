import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { zipSync } from 'fflate'
import {
  appWorkParamsFor,
  boundThemeValues,
  compileThemeParameters,
  defaultParameterStorageScope,
  effectiveThemeParameters,
  nativeThemeParameters,
  parameterSlotRank,
  parameterStorageScope,
  sortThemeParameterScopes,
  validAppParameterValues
} from '../src/shared/themeParameters'
import { EMPTY_THEME_CHOICE, themeParameterKey, type ThemePack } from '../src/shared/themePack'
import { DEFAULT_KEVIN_HUD, type KevinHudFrame } from '../src/shared/kevinHud'
import { emptyModuleData } from '../src/shared/themeModules'
import { readThemeArchive } from '../src/main/services/settingsBackupArchive'
import { compileTheme } from '../src/main/services/themePackage'
import { themedHudFrame, updateHudTheme } from '../src/main/services/themeHudSkin'
import { resolvePackPalette } from '../src/renderer/src/theme/paletteTokens'

const host = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => host.root, getVersion: () => '3.1.0', isPackaged: false }
}))
vi.mock('../theme-sdk/creators.signal-deck.kltheme?asset', () => ({
  default: resolve('theme-sdk/creators.signal-deck.kltheme')
}))
vi.mock('../theme-sdk/official.classics.kltheme?asset', () => ({
  default: resolve('theme-sdk/official.classics.kltheme')
}))
vi.mock('../theme-sdk/official.kevinhud.kltheme?asset', () => ({
  default: resolve('theme-sdk/official.kevinhud.kltheme')
}))
vi.mock('../theme-sdk/official.qinglan.kltheme?asset', () => ({
  default: resolve('theme-sdk/official.qinglan.kltheme')
}))

const id = 'test.scope'
const declarations = [
  {
    scope: 'theme', id: 'ink', name: '应用墨色', kind: 'color', default: '#112233',
    storageScope: 'app', bindings: [{ to: 'area', property: 'color' }]
  },
  {
    scope: 'theme', id: 'shade', name: '全局暗部', kind: 'color', default: '#445566',
    bindings: [{ to: 'palette', property: 'brand' }]
  },
  {
    scope: 'transition.launch', id: 'sweep', name: '启动时长', kind: 'number',
    default: 600, min: 100, max: 2000, bindings: [{ to: 'effect', property: 'sweepMs' }]
  },
  {
    scope: 'effect.click', id: 'bits', name: '点击字长', kind: 'number',
    default: 8, min: 3, max: 12, bindings: [{ to: 'effect', property: 'glyphLength' }]
  },
  {
    scope: 'hud', id: 'glow', name: 'HUD 光', kind: 'color', default: '#778899',
    bindings: [{ to: 'hud', property: 'color' }]
  }
]
const compiled = compileThemeParameters({ parameters: declarations }, new Set())
const pack = { manifest: { id }, parameters: compiled } as ThemePack
const key = (scope: string, parameter: string) => themeParameterKey(id, scope, parameter)
const ink = key('theme', 'ink'), shade = key('theme', 'shade')
const launch = key('transition.launch', 'sweep')
const click = key('effect.click', 'bits'), hud = key('hud', 'glow')

describe('parameters.json storageScope', () => {
  it('keeps the historical app/launcher split when a declaration omits the field', () => {
    expect(parameterStorageScope(compiled.find(p => p.id === 'shade')!)).toBe('launcher')
    expect(parameterStorageScope(compiled.find(p => p.id === 'sweep')!)).toBe('app')
    expect(parameterStorageScope(compiled.find(p => p.id === 'bits')!)).toBe('launcher')
    expect(parameterStorageScope(compiled.find(p => p.id === 'glow')!)).toBe('app')
    expect(parameterStorageScope(compiled.find(p => p.id === 'ink')!)).toBe('app')
    expect(defaultParameterStorageScope('transition.launch')).toBe('app')
    expect(defaultParameterStorageScope('hud')).toBe('app')
    expect(defaultParameterStorageScope('effect.click')).toBe('launcher')
    expect(defaultParameterStorageScope('material.cryo')).toBe('launcher')
  })

  it('rejects an unknown layer while accepting both explicit layers', () => {
    expect(() => compileThemeParameters({ parameters: [{ ...declarations[0], storageScope: 'desktop' }] }, new Set()))
      .toThrow('存储作用域')
    expect(() => compileThemeParameters(
      { parameters: [{ ...declarations[4], storageScope: 'launcher' }] }, new Set()))
      .toThrow('HUD 参数')
    for (const storageScope of ['app', 'launcher']) {
      const [parameter] = compileThemeParameters(
        { parameters: [{ ...declarations[0], storageScope }] }, new Set())
      expect(parameter.storageScope).toBe(storageScope)
    }
  })

  it('sorts reusable parameter groups by the host setting-slot order', () => {
    expect(sortThemeParameterScopes([
      'module.card', 'hud', 'transition.launch', 'effect.click', 'ambience.carrier',
      'material.cryo', 'target.cards', 'theme'
    ])).toEqual([
      'theme', 'target.cards', 'material.cryo', 'ambience.carrier',
      'effect.click', 'transition.launch', 'hud', 'module.card'
    ])
    expect(parameterSlotRank('theme')).toBeLessThan(parameterSlotRank('module.card'))
  })
})

describe('public visibleWhen conditions', () => {
  const ink = {scope:'theme',id:'ink',name:'可见条件颜色',kind:'color',default:'#112233',bindings:[]}
  const detail = {
    scope:'theme',id:'detail',name:'可见条件选项',kind:'enum',default:'a',
    options:[{value:'a',label:'甲'},{value:'b',label:'乙'}],bindings:[],
    visibleWhen:{parameter:'ink',equals:'#000000'}
  }
  it('keeps a condition that references a sibling declaration in the same scope', () => {
    const [first, second] = compileThemeParameters({parameters:[ink,detail]},new Set())
    expect(first.visibleWhen).toBeUndefined()
    expect(second.visibleWhen).toEqual({parameter:'ink',equals:'#000000'})
  })
  it('rejects self references, missing owners and values the owner does not accept', () => {
    expect(()=>compileThemeParameters({parameters:[ink,{...detail,visibleWhen:{parameter:'detail',equals:'a'}}]},new Set()))
      .toThrow('可见条件')
    expect(()=>compileThemeParameters({parameters:[ink,{...detail,visibleWhen:{parameter:'missing',equals:'a'}}]},new Set()))
      .toThrow('可见条件')
    expect(()=>compileThemeParameters({parameters:[ink,{...detail,visibleWhen:{parameter:'ink',equals:'#FFF'}}]},new Set()))
      .toThrow('可见条件')
  })
})

describe('app override composition', () => {
  it('overlays only the active app and never bleeds A values into B', () => {
    const base = { [ink]: '#101010', [shade]: '#202020' }
    const a = effectiveThemeParameters([pack], base, { [ink]: '#AA0000' })
    const b = effectiveThemeParameters([pack], base, { [ink]: '#00BB00' })
    expect(a[ink]).toBe('#AA0000')
    expect(b[ink]).toBe('#00BB00')
    expect(a[shade]).toBe(b[shade])
    expect(b[shade]).toBe('#202020')
    expect(effectiveThemeParameters([pack], base)).toBe(base)
    expect(effectiveThemeParameters([pack], base, { [ink]: 'not-a-colour' })).toBe(base)
  })

  it('lets an explicit app value win over the app native brand, while global values keep the old brand priority', () => {
    const branded = nativeThemeParameters([pack], { [shade]: '#111111' }, '#AABBCC', { [ink]: '#00FF00' })
    expect(branded[shade]).toBe('#AABBCC')
    expect(branded[ink]).toBe('#00FF00')
    expect(nativeThemeParameters([pack], { [shade]: '#111111' }, '#AABBCC')[shade]).toBe('#AABBCC')
  })

  it('keeps old launcher values as fallback and ignores undeclared or retyped app values', () => {
    // A pre-storageScope package may already have the now-app value in choice.params.
    const legacy = { [ink]: '#ABCDEF', [shade]: '#123456' }
    expect(effectiveThemeParameters([pack], legacy, {})[ink]).toBe('#ABCDEF')
    expect(validAppParameterValues([pack], { [shade]: '#FFFFFF', [launch]: 900 })).toEqual({ [launch]: 900 })
    expect(validAppParameterValues([], { [ink]: '#ABCDEF' })).toEqual({})
    const hidden = { ...pack, parameters: compiled.filter(p => p.id !== 'ink') } as ThemePack
    const savedApp = { [ink]: '#ABCDEF' }
    expect(validAppParameterValues([hidden], savedApp)).toEqual({})
    expect(effectiveThemeParameters([hidden], legacy, savedApp)[ink]).toBe('#ABCDEF')
    // The AppEntry value is not deleted by a temporary hot-reload failure; it
    // applies again as soon as the declaration returns.
    expect(validAppParameterValues([pack], savedApp)).toEqual(savedApp)
    expect(effectiveThemeParameters([pack], legacy, savedApp)[ink]).toBe('#ABCDEF')
  })

  it('applies app launch overrides without promoting launcher click or theme values', () => {
    const result = appWorkParamsFor(pack, { [shade]: '#111111' }, {
      [ink]: '#AA0000', [shade]: '#BB0000', [launch]: 1200, [click]: 11
    })
    expect(result[ink]).toBe('#AA0000')
    expect(result[launch]).toBe(1200)
    expect(result[shade]).toBe('#111111')
    expect(result[click]).toBeUndefined()
  })

  it('exposes the app values through the same binding reader the runtime uses', () => {
    expect(boundThemeValues(pack, 'theme', 'area', { [ink]: '#AA0000' }).color).toBe('#AA0000')
    expect(boundThemeValues(pack, 'transition.launch', 'effect', { [launch]: 1200 }).sweepMs).toBe(1200)
    expect(boundThemeValues(pack, 'hud', 'hud', { [hud]: '#00BB00' }).color).toBe('#00BB00')
  })
})

describe('appearance editor read source', () => {
  it('routes the same declared scope to the app or launcher layer without leaking values', async () => {
    const { packParameterProps } = await import('../src/renderer/src/components/ThemeParameterSettings')
    const entry = { id: 'app-a', themeWorkParams: { [ink]: '#AA0000' } }
    const saved = { [shade]: '#123456' }
    const app = packParameterProps(pack, 'theme', saved, () => {}, entry, { layer: 'app' })
    expect(app.values).toEqual({ ink: '#AA0000' })
    expect(app.hidden).toBe(false)
    const launcher = packParameterProps(pack, 'theme', saved, () => {}, entry, { layer: 'launcher' })
    expect(launcher.values).toEqual({ shade: '#123456' })
    expect(launcher.hidden).toBe(false)
    expect(packParameterProps(pack, 'theme', saved, () => {}, undefined, { layer: 'app' }).hidden)
      .toBe(true)
    const writes: unknown[] = []
    vi.stubGlobal('window', { api: {
      updateApp: (appId: string, patch: unknown) => {
        writes.push(['app', appId, patch])
        return Promise.resolve()
      },
      themeChoose: (edit: unknown) => {
        writes.push(['launcher', edit])
        return Promise.resolve()
      }
    } })
    try {
      await app.onChange({ ink: '#00BB00' })
      await launcher.onChange({ shade: '#654321' })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(writes).toEqual([
      ['app', 'app-a', { themeWorkParams: { [ink]: '#00BB00' } }],
      ['launcher', { params: { [shade]: '#654321' } }]
    ])
  })
})

describe('shipped Signal Deck compatibility', () => {
  it('keeps the shipped ink retired and lets the active app palette own the signal colour', async () => {
    const archive = await readThemeArchive(resolve('theme-sdk/creators.signal-deck.kltheme'))
    const current = compileTheme(archive, '3.1.4-beta.2')
    expect(current.parameters.some(parameter => parameter.id === 'ink')).toBe(false)
    // The retired per-app ink must not become editable again, and an old saved
    // value must not leak into any binding.
    const signalInk = themeParameterKey('creators.signal-deck', 'theme', 'ink')
    const retired = { [signalInk]: '#E7395C' }
    expect(validAppParameterValues([current], retired)).toEqual({})
    expect(boundThemeValues(current, 'theme', 'area', retired).color).toBeUndefined()
    // The app's existing launcher theme colour is the signal colour; the
    // archive's old fixed blue only remains a no-app fallback.
    const native = {
      getPropertyValue: (name: string) => (name === '--brand' ? '#E7395C' : '#ffffff')
    } as CSSStyleDeclaration
    const palette = resolvePackPalette(current, native, true, false, retired)
    expect(palette.properties['--brand']).toBeUndefined()
    expect(palette.colors.brand).toBe('#E7395C')
  })
})

describe('independent HUD snapshot', () => {
  it('uses the active HUD session application for its rain field and palette', () => {
    const archive = new Map(Object.entries({
      'manifest.json':{id, name:'场景测试', author:'本地测试', license:'MIT', version:'1.0.0',
        schemaVersion:2, minLauncherVersion:'3.0.0', capabilities:['ambience','hud','parameters']},
      'hud/skin.json':{glyphFlow:'rain'},
      'ambience/carrier.json':{kind:'digital',density:20},
      'parameters.json':{parameters:[{scope:'ambience.carrier',id:'drops',name:'密度',storageScope:'app',
        kind:'number',min:0,max:300,default:20,bindings:[{to:'ambience',property:'density'}]},
        {...declarations[0],bindings:[{to:'palette',property:'brand'}]}]}
    }).map(([path, data]) => [path,Buffer.from(JSON.stringify(data))]))
    const pack = compileTheme(archive, '3.1.0')
    const density = key('ambience.carrier','drops')
    updateHudTheme({packs:[pack],safe:false,choice:{...EMPTY_THEME_CHOICE,params:{[density]:30}}})
    try {
      const frame = {config:{...DEFAULT_KEVIN_HUD,skin:id},phase:'monitor',appName:'应用',
        nativeBrand:'#BB8811',iconUrl:null,fontFamily:null,values:{}} as KevinHudFrame
      expect(themedHudFrame({...frame,appParams:{[density]:50,[ink]:'#AA0000'}}).themeSkin)
        .toMatchObject({rainDensity:50,accent:'#AA0000'})
      expect(themedHudFrame(frame).themeSkin).toMatchObject({rainDensity:30,accent:'#BB8811'})
    } finally { updateHudTheme({packs:[],safe:false}) }
  })

  it('follows the active app theme colour and ignores the retired global signal ink', async () => {
    const archive = await readThemeArchive(resolve('theme-sdk/creators.signal-deck.kltheme'))
    const pack = compileTheme(archive, '3.1.4-beta.2')
    updateHudTheme({
      packs: [pack],
      safe: false,
      choice: { ...EMPTY_THEME_CHOICE, global: pack.manifest.id }
    }, emptyModuleData())
    const signalInk = themeParameterKey(pack.manifest.id, 'theme', 'ink')
    const config = { ...DEFAULT_KEVIN_HUD, skin: pack.manifest.id }
    const frame = (nativeBrand: string, appParams?: Record<string, string>): KevinHudFrame => ({
      config, nativeBrand, appGlass: null, appName: '应用',
      iconUrl: null, fontFamily: null, phase: 'monitor', values: {},
      ...(appParams && { appParams })
    })
    expect(themedHudFrame(frame('#AA0000')).themeSkin?.accent).toBe('#AA0000')
    expect(themedHudFrame(frame('#00BB00')).themeSkin?.accent).toBe('#00BB00')
    // A stale saved ink value cannot override the active app's colour.
    expect(themedHudFrame(frame('#AA0000', { [signalInk]: '#17468C' })).themeSkin?.accent)
      .toBe('#AA0000')
    // The old launcher-wide value is ignored as well; the app still owns the HUD.
    updateHudTheme({
      packs: [pack],
      safe: false,
      choice: { ...EMPTY_THEME_CHOICE, global: pack.manifest.id, params: { [signalInk]: '#17468C' } }
    }, emptyModuleData())
    expect(themedHudFrame(frame('#00BB00')).themeSkin?.accent).toBe('#00BB00')
  })
})

describe('real storage and validator entry', () => {
  beforeEach(async () => {
    const base = process.env.KL_CREATOR_AUDIT_TMP || tmpdir()
    await mkdir(base, { recursive: true })
    host.root = await mkdtemp(join(base, 'kl-param-scope-'))
  })
  afterEach(async () => {
    await rm(host.root, { recursive: true, force: true })
  })

  it('stores app values with the app and launcher values with the theme choice', async () => {
    const { AppStore } = await import('../src/main/services/appStore')
    await writeFile(AppStore.file(), JSON.stringify({
      version: 14,
      apps: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]
    }))
    await AppStore.reload()
    await AppStore.patchApp('a', { themeWorkParams: { [ink]: '#AA0000' } })
    await AppStore.patchApp('b', { themeWorkParams: { [ink]: '#00BB00' } })
    await AppStore.reload()
    const [a, b] = (await AppStore.load()).apps
    expect(a.themeWorkParams).toEqual({ [ink]: '#AA0000' })
    expect(b.themeWorkParams).toEqual({ [ink]: '#00BB00' })
    await AppStore.patchApp('a', { themeWorkParams: { [ink]: null } })
    await AppStore.reload()
    expect((await AppStore.load()).apps[0].themeWorkParams).toBeUndefined()
  })

  it('validates app writes against the installed declaration and keeps HUD data separate', async () => {
    const { installThemeFile, validateInstalledThemeParams } = await import('../src/main/services/themeRegistry')
    const manifest = {
      id, name: '作用域测试', author: '本地测试', license: 'MIT', version: '1.0.0',
      minLauncherVersion: '3.0.0', schemaVersion: 2, capabilities: ['parameters', 'hud']
    }
    const files = {
      'manifest.json': Buffer.from(JSON.stringify(manifest)),
      'parameters.json': Buffer.from(JSON.stringify({ parameters: declarations })),
      'hud/skin.json': Buffer.from(JSON.stringify({ radius: 3 }))
    }
    const file = join(host.root, 'scope.kltheme')
    await writeFile(file, zipSync(files))
    await installThemeFile(file)
    await expect(validateInstalledThemeParams({ [ink]: '#AA0000' }, 'app')).resolves.toBeUndefined()
    await expect(validateInstalledThemeParams({ [shade]: '#BB0000' }, 'app')).rejects.toThrow('应用作用域')
    await expect(validateInstalledThemeParams({ [hud]: '#00BB00' }, 'app')).rejects.toThrow('HUD 参数')
    await expect(validateInstalledThemeParams({ [ink]: '#00BB00' }, 'app')).resolves.toBeUndefined()
    // Launcher/global writes keep accepting the old app-layer fallback for
    // package-upgrade compatibility; the app value still wins at runtime.
    await expect(validateInstalledThemeParams({ [ink]: '#17468C' })).resolves.toBeUndefined()
    await expect(validateInstalledThemeParams({ [key('theme', 'missing')]: '#17468C' })).rejects.toThrow('声明范围')
  })
})
