import { semanticTarget } from '@shared/themeChoice'

const generated = new WeakMap<Element,string>()
const omit = 'script,style,svg *,[data-extension-mount]'
const decoration = '[data-kl-ornament],.kl-weather,.kl-weather-feedback,.kl-shader,.kl-snow-cap,.kl-page-mist,.kl-transition'
const changingClasses = new Set(['active','selected','open','disabled','glass','ghost','sm','on','off','dragging','hidden'])
const slug = (label: string) => label.replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/^[^a-zA-Z]+/,'').slice(0,35)
function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i),16777619)
  return (h >>> 0).toString(36)
}
function part(el: Element) {
  const identity = el.getAttribute('data-module-id') || el.getAttribute('data-appearance-section') || el.id ||
    el.getAttribute('name') || [...el.classList].find(c => !changingClasses.has(c)) || el.localName
  return slug(identity) || 'element'
}
function siblingNames(parent:Element) {
  const groups=new Map<string,Element[]>(), result=new Map<Element,string>()
  for(const el of parent.children) {
    if(!(el instanceof HTMLElement) || el.matches(omit) || el.matches(decoration)) continue
    const segment=part(el), group=groups.get(segment)
    if(group) group.push(el); else groups.set(segment,[el])
  }
  for(const [segment,group] of groups) {
    if(group.length===1) {result.set(group[0],segment);continue}
    const byLabel=new Map<string,Element[]>()
    for(const el of group) {
      const label=el.getAttribute('aria-label') || el.getAttribute('title') ||
        el.querySelector(':scope > .settings-main > .settings-name')?.textContent ||
        (/^(BUTTON|H[1-6]|LABEL)$/.test(el.tagName) ? el.textContent?.trim() : '') || ''
      const items=byLabel.get(label)
      if(items) items.push(el);else byLabel.set(label,[el])
    }
    for(const [label,items] of byLabel) items.forEach((el,i)=>
      result.set(el,segment+(label ? '-'+hash(label) : '')+(items.length>1 ? '-'+(i+1):'')))
  }
  return result
}
/** Add stable, selector-free identifiers to the live tree. Explicit author targets take precedence. */
export function ensureAppearanceTargets(root: Element): void {
  const all = [root,...root.querySelectorAll('*')]
  const siblings=new Map<Element,Map<Element,string>>()
  for (const el of all) {
    if (!(el instanceof HTMLElement) || el.matches(omit) || el.closest(decoration)) continue
    const current = el.dataset.appearanceTarget
    if (current && current !== generated.get(el)) continue
    const parent = el.parentElement
    const prefix = parent?.closest<HTMLElement>('[data-appearance-target]')?.dataset.appearanceTarget
    if (!prefix) continue
    const page = el.closest<HTMLElement>('main[data-appearance-target]')?.dataset.appearanceTarget
    const special = page && (el.classList.contains('page-body') ? 'body' : el.classList.contains('page-header') ? 'header' : null)
    if(!parent) continue
    if(!siblings.has(parent)) siblings.set(parent,siblingNames(parent))
    const suffix=siblings.get(parent)?.get(el) ?? part(el)
    let target = el.matches('nav.rail') ? 'app.rail' : special ? page + '.' + special : prefix + '.' + suffix
    if (target.length > 174) target = (page || 'app') + '.node-' + hash(target)
    if (semanticTarget(target) && current !== target) { el.dataset.appearanceTarget = target; generated.set(el,target) }
  }
}
