import { parameterScope, semanticTarget } from './themeChoice'
import {
  AREA_PRESENTATION, GLYPH_LAYOUTS, GLYPH_RELEASES,
  isScreenPass,
  THEME_SWEEP_DIRECTIONS,
  themeParameterKey,
  type ThemeChoice,
  type ThemeBindingTarget,
  type ThemeControlLayer,
  type ThemePack,
  type ThemeParameter,
  type ThemeParameterControl,
  type ThemeParameterScope,
  type ThemeParameterStorageScope,
  type ThemeParamValue
} from './themePack'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const simpleId = (value: unknown): value is string => semanticTarget(value) && !value.includes('.')
const validColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)
function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 96) throw Error('主题参数名称无效')
  return value
}
function number(value: unknown, min = -10000, max = 10000) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw Error('主题参数范围无效')
  return value
}
export function validThemeParameterValue(
  parameter: ThemeParameter,
  value: unknown
): value is ThemeParamValue {
  switch (parameter.kind) {
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= parameter.min! &&
        value <= parameter.max!
      )
    case 'boolean':
      return typeof value === 'boolean'
    case 'color':
      return validColor(value)
    case 'enum':
      return parameter.options!.some((option) => option.value === value)
  }
}
type Rule = [number, number] | 'color' | 'boolean' | string[]
const rules: Record<string, Record<string, Rule>> = {
  palette: { brand: 'color' },
  material: { blur: [0, 64], grain: [0, 1], saturation: [0, 3], brightness: [0.25, 2], finish: ['lightguide','matte','scan'] },
  area: {
    ...Object.fromEntries(Object.entries(AREA_PRESENTATION).map(([key, values])=>[key,[...values]])),
    cut: [0, 32],
    radius: [0, 48],
    rim: [0, 4],
    shimmer: 'boolean',
    ripple: 'boolean',
    color: 'color',
    shape: ['crystal', 'native']
  },
  ambience: {
    signalField: ['filament','spectrum','prism'], spotlight:'boolean',
    color: 'color', digitalRows: [1,8], field: ['drops','dots','scanlines'],
    density: [0, 300],
    wind: [-3, 3],
    thickness: [0, 14],
    seconds: [4, 150],
    gravity: [0, 3],
    rotation: [0, 3],
    twinkle: [0, 3],
    swirl: [0, 3],
    mouse: 'boolean',
    accumulation: ['off', 'static', 'dynamic'],
    kind: ['snow', 'petals', 'rain', 'fireflies', 'stars', 'leaves', 'digital']
  },
  effect: {
    color: 'color',
    count: [1, 40],
    trail: 'boolean',
    kind: ['frost', 'spark', 'ring', 'glyphs'],
    glyphLayout: [...GLYPH_LAYOUTS],
    glyphPaint: ['wire','filament','spectrum','prism','rain'],
    releaseLayout: [...GLYPH_RELEASES],
    glyphLength: [3, 12],
    glyphStepMs: [35, 140],
    sweepMs: [100, 3500],
    direction: [...THEME_SWEEP_DIRECTIONS]
  },
  hud: {
    decoration: ['rain', 'edge-glow'],
    opticalStyle: [...AREA_PRESENTATION.opticalStyle],
    cut: [0, 32],
    radius: [0, 48],
    rim: [0, 4],
    color: 'color',
    shimmer: 'boolean',
    ripple: 'boolean',
    opacity: [0, 1],
    backgroundOpacity: [0, 1],
    direction: ['left', 'right'],
    edge: ['top', 'right', 'bottom', 'left']
  }
}
function binding(raw: unknown, parameter: ThemeParameter, assets: ReadonlySet<string>): ThemeParameter['bindings'][number] {
  if (!record(raw) || !simpleId(raw.property) || typeof raw.to !== 'string') throw Error('主题参数绑定无效')
  const { to, property } = raw
  if (to === 'hud' && property === 'decoration' && raw.values !== undefined) {
    const mapping = raw.values
    if (parameter.kind !== 'enum' || !record(mapping) || Object.keys(mapping).length !== parameter.options!.length ||
        !parameter.options!.every(({value}) => Object.hasOwn(mapping, value) &&
          (mapping[value] === 'rain' || mapping[value] === 'edge-glow')))
      throw Error('HUD 装饰选项映射无效')
    return {to, property, values: Object.fromEntries(parameter.options!.map(({value}) => [value, String(mapping[value])]))}
  }
  if (to === 'transition') {
    if (property !== 'screenPass' || parameter.scope !== 'transition.launch' || parameter.kind !== 'enum')
      throw Error('截屏转场参数必须使用启动作用域的枚举')
    if (raw.values === undefined) {
      if (!parameter.options!.every(option => isScreenPass(option.value))) throw Error('截屏转场选项无效')
      return { to, property }
    }
    const mapping = raw.values
    if (!record(mapping) || Object.keys(mapping).length !== parameter.options!.length ||
        !parameter.options!.every(option => Object.hasOwn(mapping, option.value) && isScreenPass(mapping[option.value])))
      throw Error('截屏转场映射无效')
    return { to, property, values: Object.fromEntries(parameter.options!.map(o => [o.value, String(mapping[o.value])])) }
  }
  if (raw.values !== undefined) {
    const extension = property === 'preview' && to==='palette' && parameter.scope==='theme' ? '.png'
      : property === 'css' && (to === 'area' || to === 'hud') ? '.css'
      : property === 'svg' && (to === 'area' || to === 'hud' || to === 'effect') ? '.svg' : undefined
    const mapping = raw.values
    if (!extension || parameter.kind !== 'enum' || !record(mapping) ||
        Object.keys(mapping).length !== parameter.options!.length)
      throw Error('资源绑定必须为每个枚举选项指定包内装饰文件')
    const values = Object.fromEntries(parameter.options!.map(({value}) => {
      const path = mapping[value]
      if (!Object.hasOwn(mapping, value) || (path !== null &&
          (typeof path !== 'string' || !path.endsWith(extension) || !assets.has(path))))
        throw Error('资源选项引用无效：' + value)
      return [value, path]
    }))
    return {to: to as ThemeBindingTarget, property, values}
  }
  if (to === 'uniform') {
    if (!/^u_custom_[a-zA-Z0-9_]{1,32}$/.test(property)) throw Error('着色器参数名无效')
  } else if (to !== 'module') {
    const rule =
      Object.hasOwn(rules, to) && Object.hasOwn(rules[to], property) ? rules[to][property] : undefined
    if (!rule) throw Error('主题配方属性无效：' + property)
    if (Array.isArray(rule) && typeof rule[0] === 'number') {
      if (parameter.kind !== 'number' || parameter.min! < rule[0] || parameter.max! > Number(rule[1]))
        throw Error('主题绑定数值范围不匹配：' + property)
    } else if (Array.isArray(rule)) {
      if (parameter.kind !== 'enum' || parameter.options!.some((o) => !(rule as string[]).includes(o.value)))
        throw Error('主题绑定选项不匹配')
    } else if (parameter.kind !== rule) throw Error('主题绑定类型不匹配')
  }
  return { to: to as ThemeBindingTarget, property }
}
function control(
  raw: unknown,
  params: ThemeParameter[],
  scope: string,
  assets: ReadonlySet<string>
): ThemeParameterControl {
  if (!record(raw)) throw Error('参数控件格式无效')
  const asset = (value: unknown, ext: RegExp) => {
    if (value === undefined) return undefined
    if (typeof value !== 'string' || !assets.has(value) || !ext.test(value)) throw Error('控件资源引用无效')
    return value
  }
  if (raw.kind !== 'surface') {
    const kind = raw.kind
    if (kind !== 'slider' && kind !== 'dial' && kind !== 'swatch' && kind !== 'switch' && kind !== 'select')
      throw Error('参数控件类型无效')
    return { kind, svg: asset(raw.svg, /\.svg$/), css: asset(raw.css, /\.css$/) }
  }
  const width = number(raw.width, 1, 2048),
    height = number(raw.height, 1, 2048)
  const coordinate = (v: unknown) => {
    if (typeof v === 'number') return number(v)
    if (typeof v === 'string' && params.some((p) => p.scope === scope && p.id === v && p.kind === 'number'))
      return v
    throw Error('绘图控件坐标引用无效')
  }
  if (
    !Array.isArray(raw.layers) ||
    raw.layers.length > 128 ||
    !Array.isArray(raw.handles) ||
    raw.handles.length > 32
  )
    throw Error('绘图控件图层或手柄无效')
  const layers = raw.layers.map((v): ThemeControlLayer => {
    if (!record(v) || !['rect', 'ellipse', 'line', 'path', 'image'].includes(String(v.shape)))
      throw Error('绘图形状无效')
    const layer: ThemeControlLayer = { shape: v.shape as ThemeControlLayer['shape'] }
    for (const k of ['x', 'y', 'x2', 'y2', 'width', 'height'] as const)
      if (v[k] !== undefined) layer[k] = coordinate(v[k])
    for (const k of ['fill', 'stroke'] as const)
      if (v[k] !== undefined) {
        if (
          !validColor(v[k]) &&
          v[k] !== 'none' &&
          !(
            typeof v[k] === 'string' &&
            params.some((p) => p.scope === scope && p.id === v[k] && p.kind === 'color')
          )
        )
          throw Error('绘图颜色无效')
        layer[k] = String(v[k])
      }
    if (layer.shape === 'path') {
      if (typeof v.d !== 'string' || v.d.length > 4096 || !/^[MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]+$/.test(v.d))
        throw Error('绘图路径无效')
      layer.d = v.d
    }
    if (layer.shape === 'image') {
      layer.asset = asset(v.asset, /\.(svg|png|jpe?g|webp)$/)
      if (!layer.asset) throw Error('绘图图片缺少包内资源')
    }
    return layer
  })
  const ids = new Set<string>()
  const handles = raw.handles.map((v) => {
    if (!record(v) || !simpleId(v.id) || ids.has(v.id)) throw Error('绘图手柄标识无效')
    ids.add(v.id)
    const x = coordinate(v.x),
      y = coordinate(v.y)
    if (typeof x !== 'string' && typeof y !== 'string') throw Error('绘图手柄尚未绑定参数')
    return { id: v.id, label: text(v.label), x, y }
  })
  return { kind: 'surface', width, height, layers, handles }
}
export function compileThemeParameters(raw: unknown, assets: ReadonlySet<string>): ThemeParameter[] {
  if (!record(raw) || !Array.isArray(raw.parameters) || raw.parameters.length > 512)
    throw Error('主题参数清单无效')
  const keys = new Set<string>()
  const source = raw.parameters
  const params = source.map((v): ThemeParameter => {
    if (!record(v) || !simpleId(v.id) || !parameterScope(v.scope)) throw Error('主题参数标识或作用域无效')
    const key = v.scope + '/' + v.id
    if (keys.has(key)) throw Error('同一作用域不能重复声明参数')
    keys.add(key)
    const kind = v.kind
    if (kind !== 'number' && kind !== 'boolean' && kind !== 'enum' && kind !== 'color')
      throw Error('主题参数类型无效')
    const p: ThemeParameter = {
      scope: v.scope as ThemeParameterScope,
      id: v.id,
      name: text(v.name),
      kind,
      default: v.default as ThemeParamValue,
      bindings: []
    }
    if (v.storageScope !== undefined) {
      if (v.storageScope !== 'app' && v.storageScope !== 'launcher')
        throw Error('主题参数存储作用域无效')
      if (v.scope === 'hud' && v.storageScope === 'launcher')
        throw Error('HUD 参数只能按应用保存')
      p.storageScope = v.storageScope
    }
    if (kind === 'number') {
      p.min = number(v.min ?? 0)
      p.max = number(v.max ?? 1, p.min)
      if (p.max <= p.min) throw Error('主题参数上下限相同')
      if (v.step !== undefined) p.step = number(v.step, Number.EPSILON, p.max - p.min)
    }
    if (kind === 'enum') {
      if (!Array.isArray(v.options) || !v.options.length || v.options.length > 64) throw Error('主题选项无效')
      p.options = v.options.map((o) => {
        if (!record(o) || typeof o.value !== 'string' || !/^[\w.-]{1,80}$/.test(o.value))
          throw Error('主题枚举值无效')
        return { value: o.value, label: text(o.label) }
      })
      if (new Set(p.options.map((o) => o.value)).size !== p.options.length) throw Error('主题选项重复')
    }
    if (!validThemeParameterValue(p, p.default)) throw Error('主题参数默认值无效')
    if (!Array.isArray(v.bindings) || v.bindings.length > 32) throw Error('主题参数绑定清单无效')
    p.bindings = v.bindings.map((b) => binding(b, p, assets))
    return p
  })
  params.forEach((p, i) => {
    const inherit = source[i].inherit
    if (inherit !== undefined) {
      if (!record(inherit) || !simpleId(inherit.parameter)) throw Error('主题方案继承来源无效')
      const index = params.findIndex(q => q.scope === 'theme' && q.id === inherit.parameter)
      const base = params[index]
      if (!base || base === p || source[index].inherit !== undefined) throw Error('主题方案只能继承独立的全局参数')
      const values=inherit.values
      if (values !== undefined) {
        if (base.kind !== 'enum' || !record(values) || Object.keys(values).length !== base.options!.length ||
            !base.options!.every(o => Object.hasOwn(values,o.value) && validThemeParameterValue(p,values[o.value])))
          throw Error('主题方案映射必须包含全部枚举和有效值')
      } else if (base.kind !== p.kind || !validThemeParameterValue(p,base.default))
        throw Error('主题参数继承类型不匹配')
      p.inherit = {parameter:base.id,...(values && {values:values as Record<string,ThemeParamValue>})}
    }
    const condition = source[i].visibleWhen
    if (condition !== undefined) {
      if (!record(condition) || !simpleId(condition.parameter)) throw Error('参数可见条件无效')
      const owner = params.find((q) => q.scope === p.scope && q.id === condition.parameter)
      if (!owner || owner === p || !validThemeParameterValue(owner, condition.equals))
        throw Error('参数可见条件引用无效')
      p.visibleWhen = { parameter: owner.id, equals: condition.equals }
    }
    if (source[i].control !== undefined) p.control = control(source[i].control, params, p.scope, assets)
  })
  return params
}
/**
 * Default layer for declarations written before `storageScope` existed. Launch
 * transitions and HUD skins have always been stored with the application; all
 * other visual scopes have always been launcher-wide. Keeping this mapping is
 * what makes an older package read back exactly the value it saved before.
 */
export function defaultParameterStorageScope(scope: string): ThemeParameterStorageScope {
  return scope === 'transition.launch' || scope === 'hud' ? 'app' : 'launcher'
}
export function parameterStorageScope(
  parameter: Pick<ThemeParameter, 'scope' | 'storageScope'>
): ThemeParameterStorageScope {
  return parameter.storageScope ?? defaultParameterStorageScope(parameter.scope)
}
/** Stable slot order shared by the app and launcher appearance pages. */
export function parameterSlotRank(scope: string): number {
  for (const [index, prefix] of [
    'theme',
    'target.',
    'material.',
    'ambience.',
    'effect.',
    'transition.',
    'hud',
    'module.'
  ].entries()) if (scope === prefix || scope.startsWith(prefix)) return index
  return 99
}
export function sortThemeParameterScopes(scopes: Iterable<string>): string[] {
  const list = [...scopes]
  const declared = new Map(list.map((scope, index) => [scope, index]))
  return list.sort((left, right) =>
    parameterSlotRank(left) - parameterSlotRank(right) ||
    (declared.get(left) ?? 0) - (declared.get(right) ?? 0))
}
/**
 * Keep only installed, currently declared application-level values. A package
 * that is being hot-reloaded or temporarily disabled therefore falls back to
 * the launcher value without discarding the app's saved override.
 */
export function validAppParameterValues(
  packs: readonly ThemePack[],
  values: Record<string, ThemeParamValue> | undefined
): Record<string, ThemeParamValue> {
  if (!values || typeof values !== 'object') return {}
  const byId = new Map(packs.map(pack => [pack.manifest.id, pack]))
  const result: Record<string, ThemeParamValue> = {}
  for (const [key, value] of Object.entries(values)) {
    const [owner, scope, id, ...tail] = key.split('/')
    if (tail.length) continue
    const parameter = byId.get(owner)?.parameters.find(p => p.scope === scope && p.id === id)
    if (parameter && parameterStorageScope(parameter) === 'app' && validThemeParameterValue(parameter, value))
      result[key] = value
  }
  return result
}
/** Launcher values first, then the active app's explicit overrides. */
export function effectiveThemeParameters(
  packs: readonly ThemePack[],
  saved: Record<string, ThemeParamValue>,
  appValues?: Record<string, ThemeParamValue>
): Record<string, ThemeParamValue> {
  const app = validAppParameterValues(packs, appValues)
  return Object.keys(app).length ? { ...saved, ...app } : saved
}
/**
 * Apply the app's native brand to launcher defaults, then restore explicit
 * app-level values. Choosing a per-app extension colour therefore wins over
 * the app's generic theme colour, while an app without its own value keeps the
 * long-standing "manual theme colour beats package palette" behavior.
 */
export function nativeThemeParameters(
  packs: readonly ThemePack[],
  saved: Record<string, ThemeParamValue>,
  color: string | null | undefined,
  appValues?: Record<string, ThemeParamValue>
): Record<string, ThemeParamValue> {
  return effectiveThemeParameters(packs, nativeBrandParameters(packs, saved, color), appValues)
}
/** A removed or retyped package parameter inherits its current library setting until edited again. */
export function appWorkParamsFor(
  pack: ThemePack, inherited: Record<string, ThemeParamValue>, overrides?: Record<string, ThemeParamValue>
): Record<string, ThemeParamValue> {
  if (!overrides) return inherited
  const result = { ...inherited }
  for (const parameter of pack.parameters) {
    if (parameterStorageScope(parameter) !== 'app') continue
    const key = themeParameterKey(pack.manifest.id, parameter.scope, parameter.id)
    const value = overrides[key]
    if (validThemeParameterValue(parameter, value)) result[key] = value
  }
  return result
}

/**
 * Resolve one declared parameter against saved values and legacy inheritance.
 * Unrelated packs and user values are handled generically; removed bundled
 * packs are not special-cased here because their choices are retired by ID in
 * the theme registry before this runs.
 */
export function effectiveThemeParameterValue(pack: ThemePack, p: ThemeParameter, saved: Record<string, ThemeParamValue>): ThemeParamValue {
  const input = saved[themeParameterKey(pack.manifest.id, p.scope, p.id)]
  if (validThemeParameterValue(p, input)) return input
  if (p.inherit) {
    const base=pack.parameters.find(q=>q.scope==='theme' && q.id===p.inherit!.parameter)
    if (base) {
      const value=saved[themeParameterKey(pack.manifest.id,'theme',base.id)]
      const selected=validThemeParameterValue(base,value) ? value : base.default
      const mapped=p.inherit.values ? p.inherit.values[String(selected)] : selected
      if (validThemeParameterValue(p,mapped)) return mapped
    }
  }
  return p.default
}

export function boundThemeValues(
  pack: ThemePack,
  scope: string,
  target: ThemeBindingTarget,
  saved: Record<string, ThemeParamValue>
) {
  const values: Record<string, ThemeParamValue> = {}
  for (const p of pack.parameters) {
    if (p.scope !== scope) continue
    const value = effectiveThemeParameterValue(pack, p, saved)
    for (const b of p.bindings)
      if (b.to === target) {
        if (b.values) {
          const resource = b.values[String(value)]
          if (resource != null) values[b.property] = resource
          continue
        }
        values[b.property] =
          target === 'uniform' && p.kind === 'enum'
            ? p.options!.findIndex((o) => o.value === value)
            : target === 'uniform' && typeof value === 'boolean'
              ? Number(value)
              : value
      }
  }
  return values
}

/** Apply the application's explicit native brand to all outputs driven by the package's palette input. */
export function nativeBrandParameters(packs:readonly ThemePack[],saved:Record<string,ThemeParamValue>,color?:string|null) {
  if(!validColor(color))return saved
  const overlay={...saved}
  for(const pack of packs)for(const parameter of pack.parameters){
    if(parameter.scope==='theme' && parameter.kind==='color' && parameter.bindings.some(b=>b.to==='palette' && b.property==='brand'))
      overlay[themeParameterKey(pack.manifest.id,'theme',parameter.id)]=color
  }
  return overlay
}

/** A published parameter owns its bound recipe property, including when reset to its default. */
export function effectiveThemeAmbience(pack: ThemePack, choice: ThemeChoice, brand?: string | null) {
  if (!pack.ambience) return undefined
  const theme = boundThemeValues(pack, 'theme', 'ambience', choice.params)
  const scoped = boundThemeValues(pack, 'ambience.' + pack.ambienceId, 'ambience', choice.params)
  const recipe = {
    ...pack.ambience,
    ...choice.snow,
    ...theme,
    ...scoped
  }
  // A theme without its own ambience colour follows the host brand instead of
  // baking the package's old default into the field.
  if ((!recipe.color || (pack.manifest.accentSource === 'app' && !theme.color && !scoped.color)) &&
      brand && /^#[\da-f]{6}$/i.test(brand)) recipe.color = brand
  return recipe
}
