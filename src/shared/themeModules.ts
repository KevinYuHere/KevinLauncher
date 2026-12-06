import { parameterScope, semanticTarget } from './themeChoice'

export type ModuleValue = string | number | boolean
export interface ThemeModuleAction { type: 'increment' | 'toggle' | 'timer' | 'reset'; key: string; by?: number }
export interface ThemeModuleElement {
  id: string
  kind: 'text' | 'value' | 'button' | 'input' | 'meter' | 'drawing'
  text?: string
  bind?: string
  action?: ThemeModuleAction
  asset?: string
  max?: number
  format?: 'duration'
}
/** One selectable look owned by a HUD skin extension (for example code rain or a glow edge). */
export interface HudSkinVariant {
  label: string
  params?: Record<string, ModuleValue>
}
/** An extension owns its entry, render recipe and optional editor in the per-app HUD host. */
export interface HudSkinExtension {
  slot: 'hud.skin'
  entry: {
    label: string
    control: 'switch' | 'button'
    action: 'toggleSkin'
    /** Optional looks listed as separate choices in the one per-app HUD skin dropdown. */
    variants?: HudSkinVariant[]
  }
  settings?: { parameters: 'hud' }
  render: { recipe: 'hud/skin.json'; ambience?: string }
}
export interface ThemeModule {
  id: string
  name: string
  home: boolean
  floating: boolean
  width: number
  state: Record<string, ModuleValue>
  elements: ThemeModuleElement[]
  extension?: HudSkinExtension
}
export interface ThemeModulePage { id: string; name: string; modules: string[] }
export interface ThemeModulePatch {
  id: string
  target: string
  op: 'before' | 'after' | 'append' | 'replace' | 'remove' | 'move'
  module?: string
  parameters?: string
  destination?: string
}
export interface ModuleInstance {
  enabled?: boolean
  position?: { x: number; y: number }
  values?: Record<string, ModuleValue>
  started?: Record<string, number>
}
export interface ModuleData {
  version: 1
  instances: Record<string, ModuleInstance>
  disabledPacks: string[]
}
export type ModuleEdit =
  | { type: 'pack'; pack: string; enabled: boolean }
  | { type: 'enable'; pack: string; module: string; enabled: boolean }
  | { type: 'position'; pack: string; module: string; x: number; y: number }
  | { type: 'act'; pack: string; module: string; element: string; value?: string }

export interface ModulePlatformApi {
  moduleData(): Promise<ModuleData>
  moduleEdit(edit: ModuleEdit): Promise<void>
  moduleFloat(pack: string, module: string): Promise<void>
  onModuleData(listener: () => void): () => void
}
export const emptyModuleData = (): ModuleData => ({version: 1, instances: {}, disabledPacks: []})
export const moduleKey = (pack: string, module: string) => pack + '/' + module
export const isModuleId = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && /^[a-zA-Z][\w-]*$/.test(v) && !['constructor','prototype','__proto__'].includes(v)
export const isModuleValue = (v: unknown): v is ModuleValue =>
  typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) ||
  (typeof v === 'string' && v.length <= 512)
const fail = (field: string): never => { throw Error('模块声明无效：' + field) }
function object(value: unknown, fields?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('对象')
  if (fields && Object.keys(value).some(key => !fields.includes(key))) return fail('未知字段')
  return value as Record<string,unknown>
}
function id(value: unknown) { return isModuleId(value) ? value : fail('标识') }
function label(value: unknown) { return typeof value === 'string' && value.trim() && value.length <= 160 ? value : fail('文字') }
function flag(value: unknown, initial: boolean) { return value === undefined ? initial : typeof value === 'boolean' ? value : fail('开关') }
function range(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fail('数值')
}
function unique(items: string[]) { if (new Set(items).size !== items.length) fail('标识重复') }
function hudVariants(value: unknown): HudSkinVariant[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.length || value.length > 8) return fail('HUD 换肤方案')
  const seen = new Set<string>()
  return value.map(raw => {
    const item = object(raw, ['label', 'params'])
    const name = label(item.label)
    if (seen.has(name)) fail('HUD 换肤方案重复')
    seen.add(name)
    const variant: HudSkinVariant = { label: name }
    if (item.params !== undefined) {
      const entries = Object.entries(object(item.params))
      if (!entries.length || entries.length > 16) fail('HUD 换肤参数')
      variant.params = Object.fromEntries(entries.map(([key, input]) => [
        id(key), isModuleValue(input) ? input : fail('HUD 换肤参数值')
      ]))
    }
    return variant
  })
}

export function compileThemeModule(name: string, raw: unknown, assetNames: ReadonlySet<string>): ThemeModule {
  const obj = object(raw, ['name','home','floating','width','state','elements','extension'])
  let extension: HudSkinExtension | undefined
  if (obj.extension !== undefined) {
    const contribution = object(obj.extension, ['slot', 'entry', 'settings', 'render'])
    const entry = object(contribution.entry, ['label', 'control', 'action', 'variants'])
    const render = object(contribution.render, ['recipe', 'ambience'])
    if (contribution.slot !== 'hud.skin' || render.recipe !== 'hud/skin.json') return fail('HUD 皮肤插槽或配方')
    if ((entry.control !== 'switch' && entry.control !== 'button') || entry.action !== 'toggleSkin') return fail('HUD 换肤入口')
    if (render.ambience !== undefined && (typeof render.ambience !== 'string' ||
        !/^ambience\/[\w-]+\.json$/.test(render.ambience))) return fail('HUD 环境配方')
    const variants = hudVariants(entry.variants)
    extension = { slot: 'hud.skin', entry: { label: label(entry.label), control: entry.control, action: entry.action,
      ...(variants.length && {variants}) },
      render: { recipe: render.recipe, ...(typeof render.ambience === 'string' && {ambience: render.ambience}) } }
    if (contribution.settings !== undefined) {
      const settings = object(contribution.settings, ['parameters'])
      if (settings.parameters !== 'hud') return fail('HUD 参数作用域')
      extension.settings = {parameters: 'hud'}
    }
  }
  const fields = Object.entries(object(obj.state ?? {}))
  if (fields.length > 48) fail('状态超过 48 项')
  const state = Object.fromEntries(fields.map(([key,v]) => [id(key),isModuleValue(v) ? v : fail('状态初始值')]))
  const stateKey = (value: unknown) => {
    const key = id(value)
    return Object.hasOwn(state,key) ? key : fail('未声明的状态 ' + key)
  }
  const elements = obj.elements ?? (extension ? [] : undefined)
  if (!Array.isArray(elements) || (!elements.length && (!extension || obj.home || obj.floating)) || elements.length > 48) return fail('元素数量')
  const items = elements.map((entry): ThemeModuleElement => {
    const e = object(entry, ['id','kind','text','bind','action','asset','max','format'])
    const kind = e.kind
    if (kind !== 'text' && kind !== 'value' && kind !== 'button' && kind !== 'input' && kind !== 'meter' && kind !== 'drawing') return fail('元素类型')
    const item: ThemeModuleElement = { id: id(e.id), kind }
    if (e.text !== undefined) item.text = label(e.text)
    if (e.bind !== undefined) item.bind = stateKey(e.bind)
    if (kind === 'button') {
      if (!item.text) fail('按钮文字')
      const a = object(e.action, ['type','key','by'])
      const key = stateKey(a.key)
      if (a.type !== 'increment' && a.type !== 'timer' && a.type !== 'toggle' && a.type !== 'reset') return fail('动作类型')
      if (a.type === 'toggle' && typeof state[key] !== 'boolean') fail('布尔状态')
      if ((a.type === 'increment' || a.type === 'timer') && typeof state[key] !== 'number') fail('数字状态')
      item.action = {type: a.type,key}
      if (a.by !== undefined) {
        if (a.type !== 'increment') fail('步长')
        item.action.by = range(a.by,-1000000,1000000)
      }
    } else if (e.action !== undefined) fail('只有按钮允许动作')
    if (kind === 'text' && !item.text) fail('静态文字')
    if ((kind === 'value' || kind === 'input' || kind === 'meter') && !item.bind) fail('绑定状态')
    if (kind === 'input' && typeof state[item.bind!] !== 'string') fail('输入绑定文本')
    if (kind === 'meter') {
      if (typeof state[item.bind!] !== 'number') fail('进度绑定数字')
      item.max = range(e.max ?? 100,1,1000000)
    }
    if (kind === 'drawing') {
      if (typeof e.asset !== 'string' || !assetNames.has(e.asset) || !/\.(?:svg|png|jpe?g|webp)$/i.test(e.asset)) return fail('包内图像')
      item.asset = e.asset
    }
    if (e.format !== undefined) {
      if (e.format !== 'duration' || kind !== 'value' || typeof state[item.bind!] !== 'number') fail('数值格式')
      item.format = 'duration'
    }
    return item
  })
  unique(items.map(e => e.id))
  return {id: id(name),name: label(obj.name),home: flag(obj.home,false),floating: flag(obj.floating,false),
    width: range(obj.width ?? 240,160,600), state,elements: items,...(extension && {extension})}
}

export function compileThemePage(name: string, raw: unknown): ThemeModulePage {
  const obj = object(raw,['name','modules'])
  if (!Array.isArray(obj.modules) || obj.modules.length > 48 || !obj.modules.length) return fail('页面模块')
  const modules = obj.modules.map(id)
  unique(modules)
  return {id:id(name), name:label(obj.name), modules}
}
export function compileThemePatch(name: string, raw: unknown): ThemeModulePatch {
  const obj = object(raw,['target','op','module','parameters','destination'])
  if (!semanticTarget(obj.target)) return fail('目标')
  const op = obj.op, target = obj.target
  if (op === 'move') {
    if (!semanticTarget(obj.destination) || obj.destination === target || obj.module !== undefined || obj.parameters !== undefined) return fail('移动目标')
    return {id:id(name),target,op,destination:obj.destination}
  }
  if (obj.destination !== undefined) return fail('位置')
  if (obj.parameters !== undefined) {
    if (op === 'remove' || obj.module !== undefined || !parameterScope(obj.parameters) || obj.parameters === 'hud')
      return fail('设置插入位置或参数组')
    if (op === 'before' || op === 'after' || op === 'append' || op === 'replace')
      return {id:id(name),target,op,parameters:obj.parameters}
    return fail('操作')
  }
  if (op === 'remove' && obj.module === undefined) return {id:id(name),target,op}
  if (op === 'before' || op === 'after' || op === 'replace' || op === 'append') return {id:id(name),target,op,module:id(obj.module)}
  return fail('操作')
}

export function moduleValue(def: ThemeModule, instance: ModuleInstance, key: string, now: number,
  bindings: Record<string, unknown> = {}): ModuleValue {
  const bound = bindings[key]
  const saved = instance.values?.[key], initial = def.state[key]
  const base = isModuleValue(saved) && typeof saved === typeof initial ? saved :
    isModuleValue(bound) && typeof bound === typeof initial ? bound : initial
  const started = instance.started?.[key]
  return typeof base === 'number' && typeof started === 'number' ? base + Math.max(0,now - started) : base
}
