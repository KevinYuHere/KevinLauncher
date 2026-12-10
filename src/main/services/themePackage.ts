import { extname, posix } from 'node:path'
import { isSemVerVersion, compareVersions } from '@shared/version'
import { compileThemeModule, compileThemePage, compileThemePatch } from '@shared/themeModules'
import { compileThemeParameters, validThemeParameterValue } from '@shared/themeParameters'
import {
  DEFAULT_AMBIENCE,
  isScreenPass,
  SCREEN_PASS_MS,
  AREA_PRESENTATION,
  THEME_SWEEP_DIRECTIONS,
  type StandardHudControl,
  type ThemeAreaRecipe,
  type ThemeCapability,
  type ThemeMaterial,
  type ThemeTextureLayer,
  type ThemePack
} from '@shared/themePack'
import { isMediaFilename } from '@shared/mediaReferences'
import { compileGameProfile } from '@shared/extensionGames'
import { scopedThemeCss, cleanThemeSvg, checkThemeShader } from './themeSanitize'
import { OFFICIAL_CLASSICS, OFFICIAL_KEVIN_HUD } from '@shared/officialExtensions'
import type { ClassicCatalog, ClassicWork } from '@shared/classicAppearance'
import type { ThemeWorkSlot } from '@shared/themePack'

const caps: ThemeCapability[] = ['materials', 'areas', 'ambience', 'effects', 'transitions', 'hud','modules','pages','patches','parameters','gameProfiles']
import { semanticTarget, themeId } from '@shared/themeChoice'
import { GLYPH_LAYOUTS, GLYPH_RELEASES, type ThemeEffect } from '@shared/themePack'
const obj = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value)
function optionalEnum<T extends string>(value:unknown, choices:readonly T[]):T|undefined {
  if (value === undefined) return undefined
  if (!choices.includes(value as T)) throw Error('无效的外观造型：'+String(value))
  return value as T
}
function bounded(value: unknown, min: number, max: number, fallback: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw Error('主题参数超出范围')
  return value
}
function label(value: unknown, max = 96) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error('主题文字为空或过长')
  return value
}
function compileClassics(doc: Record<string, unknown>, stylesheet?: Buffer): ClassicCatalog {
  if (!stylesheet) throw Error('经典外观缺少样式资源')
  function works<K extends string>(field: string, ids: readonly K[]): ClassicWork<K>[] {
    const list = doc[field]
    if (!Array.isArray(list) || list.length > ids.length) throw Error('经典作品清单无效')
    const seen = new Set<string>()
    return list.map(item => {
      if (!obj(item) || !ids.includes(item.id as K) || seen.has(String(item.id))) throw Error('经典作品引用无效')
      seen.add(String(item.id))
      return {id: item.id as K, label: label(item.label), description: item.description ? label(item.description, 300) : undefined}
    })
  }
  function values(raw: unknown, pattern: RegExp) {
    if (!obj(raw) || Object.entries(raw).some(([k,v]) => !pattern.test(k) || typeof v !== 'string' || v.length > 320))
      throw Error('经典主题令牌无效')
    return raw as Record<string, string>
  }
  const themes = works('themes', ['starsnow', 'mitia'] as const).map((work,i) => {
    const source = (doc.themes as Record<string, unknown>[])[i]
    return {...work, description: work.description ?? '', tokens: values(source.tokens, /^--(?:sn|mt)-[a-z-]+$/),
      motion: values(source.motion, /^(?:jelly|dialogIn|dialogOut|popupIn|popupOut|page|toast)$/)}
  })
  return { themes, materials: works('materials', ['starfrost','astral'] as const),
    clicks: works('clicks', ['starsnow','mitia'] as const), launch: works('launch', ['gravity','shatter','nova'] as const),
    stylesheet: new TextDecoder('utf-8', {fatal:true}).decode(stylesheet) }
}
export function safeThemePath(name: string) {
  return (
    name.length <= 180 &&
    name.split('/').every((s) => s !== '.' && s !== '..' && isMediaFilename(s)) &&
    (/^(manifest|tokens|parameters)\.json$|^preview\.png$|^games\/[a-z][a-z0-9-]{0,39}\.json$/.test(name) ||
      /^(locales|materials|areas|ambience|effects|hud|assets|modules|pages|patches)\/[a-zA-Z\d_./-]+\.(json|css|svg|frag|png|jpg|jpeg|webp)$/.test(
        name
      ))
  )
}
function rasterBudget(data: Buffer, name: string) {
  let w = 0,
    h = 0
  if (name.endsWith('.png') && data.length >= 33 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      data.readUInt32BE(8) === 13 && data.toString('ascii', 12, 16) === 'IHDR') {
    w = data.readUInt32BE(16)
    h = data.readUInt32BE(20)
  } else if (name.endsWith('.webp') && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    const type = data.toString('ascii', 12, 16)
    if (type === 'VP8X' && data.length >= 30) {
      w = data.readUIntLE(24, 3) + 1
      h = data.readUIntLE(27, 3) + 1
    } else if (type === 'VP8 ' && data.length >= 30) {
      w = data.readUInt16LE(26) & 0x3fff
      h = data.readUInt16LE(28) & 0x3fff
    } else if (type === 'VP8L' && data.length >= 25) {
      const n = data.readUInt32LE(21)
      w = (n & 0x3fff) + 1
      h = ((n >>> 14) & 0x3fff) + 1
    }
  } else if (/\.jpe?g$/.test(name) && data.length >= 2 && data.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i + 9 < data.length; ) {
      if (data[i++] !== 255) break
      const tag = data[i++],
        length = data.readUInt16BE(i)
      if (length < 2 || i + length > data.length) break
      if ([192, 193, 194].includes(tag)) {
        h = data.readUInt16BE(i + 3)
        w = data.readUInt16BE(i + 5)
        break
      }
      i += length
    }
  }
  if (!w || !h || w > 4096 || h > 4096 || w * h > 16 * 1024 * 1024)
    throw Error('图片无效或超过 4096 像素：' + name)
  return w * h
}
export function compileTheme(files: Map<string, Buffer>, launcherVersion: string, assetRevision?:string): ThemePack {
  if (files.size > 256) throw Error('扩展包资源超出预算')
  const warnings = new Set<string>(),
    warn = (s: string) => warnings.add(s)
  let bytes = 0,
    textures = 0,
    pixels = 0
  const paths = new Set<string>(),
    source = new TextDecoder('utf-8', { fatal: true })
  for (const [name, data] of files) {
    if (!safeThemePath(name) || paths.has(name.toLowerCase())) throw Error('扩展包文件名无效：' + name)
    paths.add(name.toLowerCase())
    bytes += data.length
    if (bytes > 30 * 1024 * 1024) throw Error('扩展包资源超出预算')
    if (/\.(png|jpe?g|webp)$/i.test(name)) {
      textures++
      pixels += rasterBudget(data, name)
      if (textures > 32 || pixels > 32 * 1024 * 1024) throw Error('扩展包资源超出预算')
    } else if (data.length > 512 * 1024) throw Error('主题文本文件过大：' + name)
  }
  const json = (name: string): Record<string, unknown> => {
    const data = files.get(name)
    if (!data) throw Error('主题缺少 ' + name)
    let parsed: unknown
    try { parsed = JSON.parse(source.decode(data)) }
    catch (error) { throw Error(name + ' 的 UTF-8 或 JSON 格式无效：' + (error instanceof Error ? error.message : String(error))) }
    if (!obj(parsed)) throw Error('扩展文件格式错误：' + name)
    return parsed
  }
  const doc = json('manifest.json')
  if (
    doc.schemaVersion !== 2 ||
    !themeId(doc.id) ||
    !isSemVerVersion(doc.version) ||
    !isSemVerVersion(doc.minLauncherVersion) ||
    compareVersions(doc.minLauncherVersion, launcherVersion) > 0
  )
    throw Error('主题标识、版本或所需启动器版本不兼容')
  if (!Array.isArray(doc.capabilities) || !doc.capabilities.every((v) => caps.includes(v as ThemeCapability)))
    throw Error('主题缺少可用的模块声明')
  if (doc.hostModule !== undefined &&
      (doc.id !== OFFICIAL_KEVIN_HUD || doc.hostModule !== 'kevinHud' || !doc.capabilities.includes('modules')))
    throw Error('原生模块入口保留给对应的随包扩展')
  const workSlots: ThemeWorkSlot[] = ['theme', 'materials', 'ambience', 'click', 'pageTransition', 'launchTransition']
  if (doc.works !== undefined && (!Array.isArray(doc.works) || !doc.works.every(w => workSlots.includes(w)) ||
    new Set(doc.works).size !== doc.works.length)) throw Error('作品列表无效')
  const id = doc.id,
    names = new Set(files.keys())
  function asset(value: unknown, suffix: RegExp) {
    if (value === undefined) return undefined
    if (typeof value !== 'string' || !names.has(value) || !suffix.test(value))
      throw Error('主题资源引用无效：' + String(value))
    return value
  }
  const image = /\.(png|jpe?g|webp|svg)$/i
  const result: ThemePack = {
    manifest: {
      schemaVersion: 2,
      minLauncherVersion: doc.minLauncherVersion as string,
      id,
      version: doc.version as string,
      name: label(doc.name),
      author: label(doc.author),
      license: label(doc.license),
      accentSource: optionalEnum(doc.accentSource, ['app'] as const),
      description: doc.description ? label(doc.description, 300) : undefined,
      preview: asset(doc.preview, image),
      capabilities: [...new Set(doc.capabilities)],
      ...(doc.hostModule === 'kevinHud' && {hostModule: doc.hostModule}),
      ...(Array.isArray(doc.works) && {works: doc.works as ThemeWorkSlot[]})
    },
    light: {},
    dark: {},
    materials: {},
    areas: {}, modules:{}, pages:{}, patches:{}, parameters:[],
    css: {},
    svg: {},
    shaders: {},
    assetNames: [...names].filter((n) => image.test(n)),
    assetRevision,
    warnings: []
  }
  for (const key of Object.keys(doc))
    if (
      ![
        'schemaVersion',
        'minLauncherVersion',
        'id',
        'version',
        'name',
        'author',
        'license',
        'description',
        'preview',
        'capabilities',
        'accentSource',
        'hostModule',
        'works',
        '$schema'
      ].includes(key)
    )
      warn('忽略此版本未识别的字段：' + key)
  const cssAssets = new Set(result.assetNames)
  function recipe(v: Record<string, unknown>): ThemeAreaRecipe {
    return {
      inheritArtwork: v.inheritArtwork !== false,
      textStyle: optionalEnum(v.textStyle, AREA_PRESENTATION.textStyle),
      opticalStyle: optionalEnum(v.opticalStyle, AREA_PRESENTATION.opticalStyle),
      numberStyle: optionalEnum(v.numberStyle, AREA_PRESENTATION.numberStyle),
      iconStyle: optionalEnum(v.iconStyle, AREA_PRESENTATION.iconStyle),
      entryMotion: optionalEnum(v.entryMotion, AREA_PRESENTATION.entryMotion),
      treatment: optionalEnum(v.treatment, AREA_PRESENTATION.treatment),
      shape: v.shape === 'crystal' || v.shape === 'native' ? v.shape : undefined,
      material:typeof v.material==='string' && /^[a-z][a-z0-9-]{0,40}$/.test(v.material)?v.material:undefined,
      rim:v.rim===undefined?undefined:bounded(v.rim,0,4,1),
      shimmer:typeof v.shimmer==='boolean'?v.shimmer:undefined,
      ripple:typeof v.ripple==='boolean'?v.ripple:undefined,
      color:
        v.color === undefined
          ? undefined
          : hex(v.color)
            ? v.color
            : (() => {
                throw Error('主题区域颜色无效')
              })(),
      cut: bounded(v.cut, 0, 32, 0),
      radius: bounded(v.radius, 0, 48, 0),
      svg: asset(v.svg, /\.svg$/),
      css: asset(v.css, /\.css$/),
      shader: asset(v.shader, /\.frag$/)
    }
  }
  function compileResource(name: string, data: Buffer) {
    const ext = extname(name)
    // This host stylesheet is used only from the application-bundled archive.
    if (id === OFFICIAL_CLASSICS && name === 'areas/classics.css') return
    if (id === OFFICIAL_CLASSICS && name === 'areas/classics.json') {
      result.classics = compileClassics(json(name), files.get('areas/classics.css'))
      return
    }
    if (ext === '.css') result.css[name] = scopedThemeCss(source.decode(data), id, cssAssets, warn,assetRevision)
    if (ext === '.svg')
      result.svg[name] = cleanThemeSvg(source.decode(data), id + '-' + result.assetNames.indexOf(name), warn)
    if (ext === '.frag') result.shaders[name] = checkThemeShader(source.decode(data))
    if (ext !== '.json' || name === 'manifest.json') return
    const value = json(name)
    if (name.startsWith('games/')) {
      const key = posix.basename(name, '.json')
      const profiles = result.gameProfiles ??= {}
      if (!semanticTarget(key) || Object.keys(profiles).length >= 16) throw Error('游戏适配标识无效或超过 16 个')
      profiles[key] = compileGameProfile(value)
    } else if (name === 'tokens.json') {
      if(obj(value.design)){
        const {shadow,easing,font}=value.design
        result.design={
          shadow:typeof shadow==='string' && /^-?\d{1,2}px -?\d{1,2}px \d{1,2}px #[a-f0-9]{6}(?:[a-f0-9]{2})?$/i.test(shadow)?shadow:undefined,
          easing:typeof easing==='string' && /^(linear|ease|ease-in|ease-out|ease-in-out|cubic-bezier\(\s*(?:0(?:\.\d+)?|1)\s*,\s*-?[0-3](?:\.\d+)?\s*,\s*(?:0(?:\.\d+)?|1)\s*,\s*-?[0-3](?:\.\d+)?\s*\))$/.test(easing)?easing:undefined,
          font:typeof font==='string' && /^[\p{L}\p{N} -]{1,64}$/u.test(font)?font:undefined
        }
      }
      for (const theme of ['light', 'dark'] as const) {
        const palette = value[theme]
        if (!obj(palette)) continue
        for (const [k, v] of Object.entries(palette)) {
          if (
            !['brand', 'fg', 'fg2', 'fg3', 'chrome-fg', 'chrome-fg2', 'glass', 'rim', 'sheen'].includes(k) ||
            !hex(v)
          ) {
            warn('忽略色板令牌 ' + k)
            continue
          }
          result[theme][k] = v
        }
      }
    } else if (name.startsWith('materials/')) {
      const layerSpecs=value.layers??[]
      if(!Array.isArray(layerSpecs)||layerSpecs.length>6)throw Error('材质最多可叠加六层纹理')
      const layers:ThemeTextureLayer[]=layerSpecs.map(layer=>{
        if(!obj(layer)||typeof layer.texture!=='string')throw Error('材质纹理图层缺少包内图片')
        const placement=layer.placement??'cover'
        if(placement!=='tile'&&placement!=='corners'&&placement!=='cover')throw Error('纹理排布无效')
        return {texture:asset(layer.texture,image)!,placement,opacity:bounded(layer.opacity,0,1,1),
          scale:bounded(layer.scale,.1,8,1),rotate:layer.rotate===true}
      })
      const mat: ThemeMaterial = {
        finish:optionalEnum(value.finish,['lightguide','matte','scan'] as const),
        layers,
        name: label(value.name),
        blur: bounded(value.blur, 0, 64, 16),
        grain: bounded(value.grain, 0, 1, 0.16),
        saturation: bounded(value.saturation, 0, 3, 1),
        brightness: bounded(value.brightness, 0.25, 2, 1),
        texture: asset(value.texture, image),
        normal: asset(value.normal, image),
        shader: asset(value.shader, /\.frag$/),
      }
      const key = posix.basename(name, '.json')
      if (!semanticTarget(key) || !/^[a-z][a-z0-9-]{0,40}$/.test(key) || Object.hasOwn(result.materials,key)) throw Error('材质标识无效或重复')
      result.materials[key] = mat
    } else if (name.startsWith('areas/')) {
      const key = posix.basename(name, '.json')
      const targets = name==='areas/targets.json' && Object.hasOwn(value,'targets') ? value.targets : {[key]:value}
      if(!obj(targets)) throw Error('语义区域清单无效')
      for(const [target,entry] of Object.entries(targets)) {
        if(!semanticTarget(target)||!obj(entry)||Object.hasOwn(result.areas,target)) throw Error('主题区域无效或重复：'+target)
        if (entry.hoverMotion !== undefined && target !== 'launchButton')
          throw Error('hoverMotion 仅用于 launchButton')
        if (entry.toggleMotion !== undefined && target !== 'gamesBar')
          throw Error('toggleMotion 仅用于 gamesBar')
        result.areas[target] = {
          ...recipe(entry),
          hoverMotion: optionalEnum(entry.hoverMotion, ['rain'] as const),
          toggleMotion: optionalEnum(entry.toggleMotion, ['rain-sweep', 'none'] as const),
          ornament: optionalEnum(entry.ornament, ['hidden'] as const)
        }
      }
    } else if(name==='parameters.json') result.parameters=compileThemeParameters(value,names)
    else if(/^(modules|pages|patches)\//.test(name)) {
      const [group,file,...extra]=name.split('/')
      const key=posix.basename(file,'.json')
      if(extra.length||!semanticTarget(key)||key.includes('.')) throw Error('主题模块标识无效')
      if(group==='modules') result.modules[key]=compileThemeModule(key,value,cssAssets)
      if(group==='pages') result.pages[key]=compileThemePage(key,value)
      if(group==='patches') result.patches[key]=compileThemePatch(key,value)
    } else if (name.startsWith('ambience/')) {
      if(result.ambience) throw Error('每个包只能定义一个环境氛围')
      result.ambienceId=posix.basename(name,'.json')
      if(!semanticTarget(result.ambienceId)) throw Error('氛围标识无效')
      const d = DEFAULT_AMBIENCE
      if (!['snow', 'petals', 'rain', 'fireflies', 'stars', 'leaves', 'digital'].includes(String(value.kind)))
        throw Error('氛围类型无效')
      const depth=value.depth
      if(depth!==undefined&&(!Array.isArray(depth)||!depth.length||depth.length>3||
        depth.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>100)||!depth.some(n=>n>0)))throw Error('粒子景深比例无效')
      result.ambience = {
        ...(value.name === undefined ? {} : {name: label(value.name, 24)}),
        signalField:optionalEnum(value.signalField,AREA_PRESENTATION.opticalStyle),
        spotlight:typeof value.spotlight==='boolean' ? value.spotlight : undefined,
        field:optionalEnum(value.field,['drops','dots','scanlines'] as const),
        digitalRows:Math.round(bounded(value.digitalRows,1,8,1)),
        color:hex(value.color)?value.color:undefined,
        depth,gravity:bounded(value.gravity,0,3,1),rotation:bounded(value.rotation,0,3,1),
        twinkle:bounded(value.twinkle,0,3,0),swirl:bounded(value.swirl,0,3,1),
        attachment:value.attachment==='petals'||value.attachment==='drops'?value.attachment:'snow',        kind: value.kind as typeof d.kind,
        density: bounded(value.density, 0, 300, d.density),
        wind: bounded(value.wind, -3, 3, d.wind),
        thickness: bounded(value.thickness, 0, 14, d.thickness),
        seconds: bounded(value.seconds, 4, 150, d.seconds),
        mouse: value.mouse !== false,
        accumulation:
          value.accumulation === 'off' || value.accumulation === 'static' ? value.accumulation : 'dynamic',
        sprite: asset(value.sprite, image)
      }
    } else if (name === 'effects/click.json' || name === 'effects/hold.json') {
      const glyphs = value.kind === 'glyphs'
      if (glyphs && ((value.alphabet !== undefined && (typeof value.alphabet !== 'string' ||
          !/^[a-zA-Z0-9]{2,16}$/.test(value.alphabet) || new Set(value.alphabet).size < 2)) ||
          (value.glyphLayout !== undefined && !GLYPH_LAYOUTS.some(layout => layout === value.glyphLayout)) ||
          (value.releaseLayout !== undefined && !GLYPH_RELEASES.some(layout => layout === value.releaseLayout))))
        throw Error('字符反馈的字表或轨迹无效')
      result[name === 'effects/click.json' ? 'click' : 'hold'] = {
        kind: glyphs ? 'glyphs' : value.kind === 'spark' || value.kind === 'ring' ? value.kind : 'frost',
        ...(glyphs && {
          glyphPaint: optionalEnum(value.glyphPaint,['wire','filament','spectrum','prism','rain'] as const),
          alphabet: (value.alphabet ?? '01') as string,
          glyphLayout: value.glyphLayout as ThemeEffect['glyphLayout'],
          releaseLayout: value.releaseLayout as ThemeEffect['releaseLayout'],
          glyphLength: Math.round(bounded(value.glyphLength, 3, 12, 6)),
          glyphStepMs: bounded(value.glyphStepMs, 35, 140, 62)
        }),
        color: hex(value.color) ? value.color : '#9BE8FF',
        count: bounded(value.count, 1, 40, 10),
        trail: value.trail !== false,
        ...(value.tintSvg === true && {tintSvg: true}),
        sweepMs:bounded(value.sweepMs,100,3500,560),
        svg: asset(value.svg, /\.svg$/)
      }
    } else if (name === 'effects/pageTransition.json' || name === 'effects/launchTransition.json') {
      if (value.runtime === 'rain-sweep') {
        if (value.shader !== undefined || value.template !== undefined || value.screenPass !== undefined)
          throw Error('码雨扫过转场配方无效')
        const direction = optionalEnum(value.direction, THEME_SWEEP_DIRECTIONS)
        if (value.direction !== undefined && !direction) throw Error('码雨扫过方向无效')
        const page = name === 'effects/pageTransition.json'
        result[page ? 'pageTransition' : 'launchTransition'] = {
          runtime: 'rain-sweep',
          direction: direction ?? (page ? 'right' : 'down'),
          sweepMs: bounded(value.sweepMs, 100, 3500, page ? 720 : 1150)
        }
        return
      }
      if (value.runtime === 'screen-pass') {
        if (name !== 'effects/launchTransition.json' || !isScreenPass(value.screenPass) ||
            value.shader !== undefined || value.template !== undefined) throw Error('截屏启动转场配方无效')
        result.launchTransition = {runtime: 'screen-pass', screenPass: value.screenPass,
          sweepMs: bounded(value.sweepMs, 100, 3500, SCREEN_PASS_MS[value.screenPass]),
          ...(hex(value.tint) ? {tint: value.tint} : {})}
        return
      }
      const freezeShatter = value.runtime !== undefined
      if (freezeShatter && value.runtime !== 'freeze-shatter') throw Error('转场运行时无效')
      const runtime = freezeShatter ? 'freeze-shatter' as const : undefined
      const freezeMs = freezeShatter ? Math.round(bounded(value.freezeMs, 120, 1800, 680)) : undefined
      const shatterMs = freezeShatter ? Math.round(bounded(value.shatterMs, 160, 2400, 970)) : undefined
      const fallbackDuration = freezeShatter ? (freezeMs ?? 680) + (shatterMs ?? 970) : 560
      const transition = {
        sweepMs: bounded(value.sweepMs, 100, 3500, fallbackDuration),
        shader: undefined as string | undefined,
        ...(runtime && {
          runtime,
          freezeMs,
          shatterMs,
          shards: Math.round(bounded(value.shards, 16, 160, 96)),
          tint: hex(value.tint) ? value.tint : '#0B3A57'
        })
      }
      if (freezeShatter && name !== 'effects/launchTransition.json')
        throw Error('冻结碎裂运行时仅用于启动转场')
      if (value.shader !== undefined) transition.shader = asset(value.shader, /\.frag$/)
      else if (!freezeShatter) {
        const masks = {
          bloom: 'exp(-10.0*abs(distance(v_uv,u_origin)-u_progress*1.5))',
          ripple: '0.5+0.5*cos(28.0*(distance(v_uv,u_origin)-u_progress))',
          fade: '1.0'
        }
        const template = value.template
        if (template !== 'bloom' && template !== 'ripple' && template !== 'fade')
          throw Error('请选择可用的转场模板或包内着色器')
        transition.shader = '@builtin/' + template
        result.shaders[transition.shader] = 'void main(){float a=(' + masks[template] +
          ')*sin(u_progress*3.14159);outColor=vec4(u_brand,clamp(a,0.0,1.0));}'
      }
      result[name === 'effects/pageTransition.json' ? 'pageTransition' : 'launchTransition']=transition
    } else if (name === 'hud/skin.json') {
      result.hud = recipe(value)
      result.hud.decoration = optionalEnum(value.decoration, ['rain', 'edge-glow'] as const)
      result.hud.visibilityMotion = optionalEnum(value.visibilityMotion, ['rain-sweep'] as const)
      result.hud.handoverMotion = optionalEnum(value.handoverMotion, ['wipe', 'fade', 'none'] as const)
      result.hud.cornerStyle = optionalEnum(value.cornerStyle, ['square'] as const)
      if (value.phases !== undefined) {
        if (!obj(value.phases) || Object.keys(value.phases).some(key => key !== 'announce' && key !== 'monitor'))
          throw Error('HUD 状态只能使用 announce 和 monitor')
        result.hud.phases = {}
        for (const phase of ['announce', 'monitor'] as const) {
          const art = value.phases[phase]
          if (art === undefined) continue
          if (!obj(art) || Object.keys(art).some(key => !['css','svg','decoration'].includes(key)))
            throw Error('HUD 状态装饰无效：' + phase)
          result.hud.phases[phase] = {
            css: asset(art.css, /\.css$/),
            svg: asset(art.svg, /\.svg$/),
            decoration: optionalEnum(art.decoration, ['rain', 'edge-glow', 'none'] as const)
          }
        }
      }
      result.hud.direction = optionalEnum(value.direction, ['left', 'right'] as const)
      result.hud.edge = optionalEnum(value.edge, ['top', 'right', 'bottom', 'left'] as const)
      result.hud.glyphFlow = optionalEnum(value.glyphFlow, ['rain'] as const)
      if (value.facets !== undefined) {
        const pair = (v:unknown, min:number, max:number):v is [number,number] =>
          Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max)
        if (!Array.isArray(value.facets) || value.facets.length > 12) throw Error('HUD 折射切面最多十二个')
        result.hud.facets = value.facets.map(face => {
          if (!obj(face) || !pair(face.offset, -8, 8) || !Array.isArray(face.points) ||
            face.points.length < 3 || face.points.length > 6 || !face.points.every(p => pair(p, 0, 1)))
            throw Error('HUD 折射切面的顶点或偏移无效')
          return {points: face.points, offset: face.offset}
        })
      }
      if (value.standardControls !== undefined) {
        const controls = value.standardControls
        if (!Array.isArray(controls) || !controls.every((control): control is StandardHudControl =>
          control === 'background' || control === 'border' || control === 'radius'
        ) || new Set(controls).size !== controls.length) throw Error('HUD 原生设置组无效或重复')
        result.hud.standardControls = controls
      }
    }
  }
  for (const [name, data] of files) {
    try { compileResource(name, data) }
    catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw Error(detail.includes(name) ? detail : name + '：' + detail)
    }
  }
  for(const page of Object.values(result.pages)) for(const id of page.modules)
    if(!Object.hasOwn(result.modules,id)) throw Error('页面引用了不存在的模块：'+id)
  for (const patch of Object.values(result.patches)) {
    if (patch.module && !Object.hasOwn(result.modules, patch.module)) throw Error('补丁引用了不存在的模块：' + patch.module)
    if (patch.parameters && !result.parameters.some(p => p.scope === patch.parameters)) throw Error('补丁引用了不存在的参数组：' + patch.parameters)
  }
  for(const area of [...Object.values(result.areas),result.hud]) if(area?.material&&!Object.hasOwn(result.materials,area.material)) throw Error('区域引用了不存在的材质：'+area.material)
  for(const p of result.parameters) {
    const [kind,id]=p.scope.split('.')
    for(const b of p.bindings) if(b.to==='module') {
      const state=kind==='module'&&result.modules[id]?.state
      const expected=p.kind==='color'||p.kind==='enum'?'string':p.kind
      if(!state||!Object.hasOwn(state,b.property)||typeof state[b.property]!==expected) throw Error('模块参数绑定与状态声明不匹配：'+b.property)
    }
    if((kind==='material'&&!Object.hasOwn(result.materials,id))||(kind==='module'&&!Object.hasOwn(result.modules,id))||
      (kind==='ambience'&&id!==result.ambienceId)||(kind==='hud'&&!result.hud)) throw Error('参数引用了不存在的作用域：'+p.scope)
  }
  const declared = new Set(result.manifest.capabilities)
  const features: Record<ThemeCapability, boolean> = {
    gameProfiles: !!result.gameProfiles,
    materials: !!result.classics?.materials.length || Object.keys(result.materials).length > 0,
    areas: !!result.classics?.themes.length || Object.keys(result.areas).length > 0,
    ambience: !!result.ambience,
    effects: !!(result.click || result.hold || result.classics?.clicks.length),
    transitions: !!(result.pageTransition || result.launchTransition || result.classics?.launch.length),
    hud: !!result.hud,
    parameters: files.has('parameters.json'),
    modules: Object.keys(result.modules).length > 0,
    pages: Object.keys(result.pages).length > 0,
    patches: Object.keys(result.patches).length > 0
  }
  for (const capability of caps) {
    if (features[capability] && !declared.has(capability)) {
      throw Error('清单未声明所用能力：' + capability)
    }
  }
  if (files.has('locales/zh-CN.json')) {
    const locale = json('locales/zh-CN.json')
    if (typeof locale.name === 'string') result.manifest.name = label(locale.name)
    if (typeof locale.description === 'string') result.manifest.description = label(locale.description, 300)
  }
  for (const module of Object.values(result.modules)) for (const variant of module.extension?.entry.variants ?? []) {
    for (const [parameterId, value] of Object.entries(variant.params ?? {})) {
      const parameter = result.parameters.find(item => item.scope === 'hud' && item.id === parameterId)
      if (!parameter || !validThemeParameterValue(parameter, value))
        throw Error('HUD 换肤方案引用了无效的 HUD 参数：' + parameterId)
    }
  }
  const skinModules = Object.values(result.modules).filter(module => module.extension?.slot === 'hud.skin')
  if (skinModules.length > 1) throw Error('一个 HUD 皮肤配方只能注册一个换肤入口')
  const extension = skinModules[0]?.extension
  if (extension) {
    if (!result.hud || !files.has(extension.render.recipe)) throw Error('HUD 模块引用了不存在的皮肤配方')
    if (extension.render.ambience && (!result.ambience || extension.render.ambience !== 'ambience/' + result.ambienceId + '.json'))
      throw Error('HUD 模块引用了不存在的环境配方')
  } else if (result.hud) {
    // Upgrade earlier schema-2 packages to the same host contract without rewriting their archives.
    let moduleId = 'hudSkin', suffix = 1
    while (Object.hasOwn(result.modules, moduleId)) moduleId = 'hudSkin' + suffix++
    result.modules[moduleId] = compileThemeModule(moduleId, {
      name: result.manifest.name + ' HUD',
      extension: {
        slot: 'hud.skin',
        entry: {label: result.manifest.name, control: 'switch', action: 'toggleSkin'},
        settings: {parameters: 'hud'},
        render: {recipe: 'hud/skin.json', ...(result.ambience && {ambience: 'ambience/' + result.ambienceId + '.json'})}
      }
    }, cssAssets)
  }
  result.warnings = [...warnings]
  return result
}
