import { isNativeLaunchEffect } from './types'
import { isRetiredOfficialPack } from './officialExtensions'
import {
  EMPTY_THEME_CHOICE,
  type ThemeChoice,
  type ThemeChoiceEdit,
  type ThemeParamValue,
  type ThemeScopeChoice,
  type ThemeSlot
} from './themePack'

export const themeId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^(?:[a-z][a-z0-9-]{0,31}\.)+[a-z][a-z0-9-]{0,31}$/.test(value) &&
  value.length <= 80
const reserved = new Set(['constructor', 'prototype', '__proto__'])
export function isMaterialWorkId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const [owner, name, ...tail] = value.split('/')
  return themeId(owner) && !!name && /^[a-z][a-z0-9-]{0,40}$/.test(name) && !tail.length
}
export const semanticTarget = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 180 &&
  /^[a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*)*$/.test(value) &&
  value.split('.').every((part) => !reserved.has(part))
export const themeSlots: ThemeSlot[] = [
  'theme',
  'materials',
  'ambience',
  'click',
  'hold',
  'pageTransition',
  'launchTransition'
]
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
function selection(value: unknown, slot: ThemeSlot): string {
  if (value === 'off' || value === 'default' || value === 'mitia' || value === 'starsnow') return value
  if (slot === 'launchTransition' && isNativeLaunchEffect(value)) return value
  if (typeof value !== 'string') throw Error('主题选择标识无效')
  const [owner, name, ...tail] = value.split('/')
  if (
    !themeId(owner) ||
    tail.length ||
    (name !== undefined && (slot !== 'materials' || !isMaterialWorkId(value)))
  )
    throw Error('主题选择标识无效')
  return value
}
export const parameterScope = (s: unknown): s is import('./themePack').ThemeParameterScope =>
  semanticTarget(s) &&
  /^(?:theme|hud|(?:module|material|ambience)\.[\w-]+|effect\.(?:click|hold)|transition\.(?:page|launch)|target\..+)$/.test(
    s
  )
function parameterKey(key: string) {
  const [owner, scope, id, ...rest] = key.split('/')
  return (
    !rest.length && themeId(owner) && parameterScope(scope) && !!id && semanticTarget(id) && !id.includes('.')
  )
}
function storedParameterValue(value: unknown): value is ThemeParamValue {
  return typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10000) ||
    (typeof value === 'string' && /^(?:#[\da-f]{6}|[\w.-]{1,80})$/i.test(value))
}
export const appWorkParameterScope = (scope: string): boolean => scope === 'transition.launch'
export const clickParameterScope = (scope: string): boolean => scope === 'effect.click' || scope === 'effect.hold'

/**
 * Work overrides have the same qualified keys as the library defaults. Null is
 * a patch-only reset. The shape is deliberately declaration-agnostic: the
 * installed package validator decides whether a key is app- or launcher-level.
 */
export function isAppWorkParameters(input: unknown, patch = false): boolean {
  if (!record(input) || ![null, Object.prototype].includes(Object.getPrototypeOf(input))) return false
  const entries = Object.entries(input)
  return entries.length <= 2048 && entries.every(([key, value]) =>
    key.length <= 280 && parameterKey(key) &&
    ((patch && value === null) || storedParameterValue(value)))
}
function scopeRecord(value: unknown, readLegacy = false) {
  if (!record(value)) throw Error('主题作用域设置无效')
  const result: ThemeScopeChoice = {}
  for (const [name, id] of Object.entries(value)) {
    if (readLegacy && name === 'hud') continue
    if (!themeSlots.includes(name as ThemeSlot)) throw Error('未知的主题槽')
    if (id != null) result[name as ThemeSlot] = selection(id, name as ThemeSlot)
  }
  const interaction = result.click ?? result.hold
  if (interaction) result.click = result.hold = interaction
  return result
}
/** Targets are ordered from the containing page to the actual event/decoration target. */
export function resolveThemeSlot(
  choice: ThemeChoice,
  targets: readonly string[],
  slot: ThemeSlot,
  available?: (id: string) => boolean
): string | null {
  const usable = (v: string | undefined | null) =>
    v != null &&
    (!available || v === 'off' || v === 'default' || available(v))
  const effect = (v: string | null | undefined) => v == null ? null : usable(v) ? v : 'off'
  if (slot === 'click' || slot === 'hold') return effect(choice.click ?? choice.hold)
  const independent = slot === 'launchTransition'
  // Old choice files retain their individual global slots for round trips.
  // Launcher visuals inherit the selected theme. App effects have their own owner.
  const fallback = !independent && usable(choice.global) ? choice.global : null
  if (!Object.keys(choice.scopes).length && !Object.keys(choice.areas).length) return fallback
  const visited = new Set<string>()
  for (let i = targets.length - 1; i >= 0; i--) {
    let target = targets[i]
    while (target && !visited.has(target)) {
      visited.add(target)
      const scope = choice.scopes[target]
      const value = independent ? effect(scope?.[slot]) : [scope?.[slot], scope?.theme, choice.areas[target]].find(usable)
      if (value != null) return value
      const dot = target.lastIndexOf('.')
      target = dot < 0 ? '' : target.slice(0, dot)
    }
  }
  return fallback
}
/**
 * One-time release migration: replace every launcher visual choice with one
 * uniform extension. Legacy per-slot selections and the per-area mix are
 * cleared, the target pack is enabled, and unrelated packs' parameter values
 * are kept. The result is normalized exactly like a user edit.
 */
export function selectUniformTheme(current: ThemeChoice, id: string, clickWork = id): ThemeChoice {
  if (!themeId(id)) throw new Error('升级主题标识无效')
  return validateChoice({
    ...current,
    independentEffects: true,
    global: id,
    areas: {},
    scopes: {},
    materials: null,
    ambience: null,
    click: clickWork,
    hold: clickWork,
    pageTransition: null,
    launchTransition: null,
    disabled: current.disabled.filter((item) => item !== id && item !== clickWork)
  })
}

/**
 * Remove only exact retired official owner IDs from a saved choice. The caller
 * supplies one available theme as the safe fallback; effects fall back to the
 * explicit "off" option. User packs, fonts, sources and unrelated parameters
 * are left untouched.
 */
export function retireRemovedOfficialChoices(
  choice: ThemeChoice,
  fallbackThemeId: string | null
): { choice: ThemeChoice; changed: boolean } {
  const next = structuredClone(choice)
  let changed = false
  const ownerRetired = (value: string | null | undefined) =>
    !!value && isRetiredOfficialPack(value.split('/')[0])
  const replace = (key: 'materials' | 'ambience' | 'pageTransition' | 'launchTransition') => {
    if (!ownerRetired(next[key])) return
    next[key] = null
    changed = true
  }
  if (ownerRetired(next.global)) {
    next.global = fallbackThemeId
    changed = true
  }
  if (ownerRetired(next.click) || ownerRetired(next.hold)) {
    next.click = next.hold = 'off'
    changed = true
  }
  for (const key of ['materials', 'ambience', 'pageTransition', 'launchTransition'] as const) replace(key)
  for (const [target, id] of Object.entries(next.areas)) {
    if (!ownerRetired(id)) continue
    delete next.areas[target]
    changed = true
  }
  for (const [target, scope] of Object.entries(next.scopes)) {
    for (const [slot, id] of Object.entries(scope)) {
      if (!ownerRetired(id)) continue
      delete scope[slot as keyof ThemeScopeChoice]
      changed = true
    }
    if (!Object.keys(scope).length) delete next.scopes[target]
  }
  for (const key of Object.keys(next.params)) {
    if (!isRetiredOfficialPack(key.split('/')[0])) continue
    delete next.params[key]
    changed = true
  }
  const disabled = next.disabled.filter((id) => !isRetiredOfficialPack(id))
  if (disabled.length !== next.disabled.length) {
    next.disabled = disabled
    changed = true
  }
  return { choice: changed ? validateChoice(next) : choice, changed }
}

export function applyThemeChoiceEdit(current: ThemeChoice, edit: ThemeChoiceEdit): ThemeChoice {  if (!record(edit)) throw Error('主题更改格式无效')
  if (Object.hasOwn(edit, 'hud')) throw Error('HUD 皮肤由应用的 HUD 模块管理')
  if (themeSlots.some(slot => slot !== 'theme' && slot !== 'click' && Object.hasOwn(edit, slot)))
    throw Error('全局材质与动效设置已移除')
  const { areas, scopes, params, snow, enable, click, ...fields } = edit
  const next: ThemeChoice = {
    ...current,
    ...fields,
    independentEffects: true,
    areas: areas === null ? {} : { ...current.areas },
    scopes: scopes === null ? {} : { ...current.scopes },
    params: { ...current.params },
    snow: snow ? { ...current.snow, ...snow } : current.snow
  }
  if (Object.hasOwn(edit, 'click')) next.click = next.hold = selection(click, 'click')
  for (const [target, id] of Object.entries(areas ?? {})) {
    if (!semanticTarget(target)) throw Error('区域名称无效')
    if (id === null) delete next.areas[target]
    else next.areas[target] = selection(id, 'theme')
  }
  for (const [target, patch] of Object.entries(scopes ?? {})) {
    if (!semanticTarget(target)) throw Error('作用域名称无效')
    if (patch === null) delete next.scopes[target]
    else {
      if (!record(patch)) throw Error('主题作用域更改无效')
      const merged = { ...next.scopes[target], ...patch }
      if ('click' in patch || 'hold' in patch) throw Error('点击与长按特效由启动器统一设置')
      const scope = scopeRecord(merged)
      if (Object.keys(scope).length) next.scopes[target] = scope
      else delete next.scopes[target]
    }
  }
  for (const [key, value] of Object.entries(params ?? {})) {
    if (!parameterKey(key)) throw Error('参数标识无效')
    if (key.split('/')[1] === 'hud') throw Error('HUD 参数由应用的 HUD 模块管理')
    if (value === null) delete next.params[key]
    else next.params[key] = value
  }
  if (enable) {
    if (!themeId(enable.id) || typeof enable.enabled !== 'boolean') throw Error('主题启用状态无效')
    const active = new Set(next.disabled)
    if (enable.enabled) active.delete(enable.id)
    else active.add(enable.id)
    next.disabled = [...active]
  }
  return validateChoice(next)
}
export function validateChoice(value: unknown): ThemeChoice {
  if (!record(value)) throw Error('主题选择格式无效')
  for (const key of ['areas', 'scopes', 'params'])
    if (value[key] !== undefined && !record(value[key])) throw Error('主题选择映射格式无效')
  const result = structuredClone(EMPTY_THEME_CHOICE)
  for (const slot of themeSlots) {
    const key = slot === 'theme' ? 'global' : slot
    if (value[key] != null) result[key] = selection(value[key], slot)
  }
  result.click = result.hold = result.click ?? result.hold
  for (const [target, id] of Object.entries(value.areas ?? {})) {
    if (!semanticTarget(target)) throw Error('区域名称无效')
    result.areas[target] = selection(id, 'theme')
  }
  for (const [target, scope] of Object.entries(value.scopes ?? {})) {
    if (!semanticTarget(target)) throw Error('作用域名称无效')
    const selected = scopeRecord(scope, true)
    if (Object.keys(selected).length) result.scopes[target] = selected
  }
  // Schema-2 originally inherited both effects from the selected theme. Freeze the
  // old effective choices on read so future edits to a theme never change them.
  if (value.independentEffects !== true) {
    const previousClick = result.scopes.clickEffect
    result.click = result.hold = result.click ?? previousClick?.click ?? previousClick?.theme ?? result.areas.clickEffect ?? result.global
    result.launchTransition ??= result.global
    for (const [target, theme] of Object.entries(result.areas)) {
      if (target === 'clickEffect') continue
      const scope = result.scopes[target] ??= {}
      scope.launchTransition ??= scope.theme ?? theme
    }
    for (const [target, scope] of Object.entries(result.scopes)) {
      if (target === 'clickEffect' || !scope.theme) continue
      scope.launchTransition ??= scope.theme
    }
  }
  delete result.areas.clickEffect
  delete result.scopes.clickEffect
  if (!Array.isArray(value.disabled) || value.disabled.length > 256 || !value.disabled.every(themeId))
    throw Error('停用列表无效')
  result.disabled = [...new Set(value.disabled)]
  for (const [key, v] of Object.entries(value.params ?? {})) {
    if (
      !parameterKey(key) ||
      !storedParameterValue(v)
    )
      throw Error('主题参数无效')
    result.params[key] = v
  }
  if (value.snow) {
    if (!record(value.snow)) throw Error('环境参数无效')
    const s = value.snow
    for (const [k, min, max] of [
      ['density', 0, 300],
      ['wind', -3, 3],
      ['thickness', 0, 14],
      ['seconds', 4, 150]
    ] as const) {
      if (s[k] === undefined) continue
      const n = s[k]
      if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw Error('环境参数无效')
      ;(result.snow ??= {})[k] = n
    }
    if (s.mouse !== undefined) {
      if (typeof s.mouse !== 'boolean') throw Error('环境参数无效')
      ;(result.snow ??= {}).mouse = s.mouse
    }
    if (s.accumulation !== undefined) {
      if (s.accumulation !== 'off' && s.accumulation !== 'static' && s.accumulation !== 'dynamic')
        throw Error('环境参数无效')
      ;(result.snow ??= {}).accumulation = s.accumulation
    }
  }
  return result
}
