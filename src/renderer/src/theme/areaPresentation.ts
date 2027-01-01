import type { ThemeAreaRecipe, ThemeMaterial } from '@shared/themePack'
import './signalOptics.css'

/** Package enums stay on the actual semantic host. The stylesheet cannot cross another area's boundary. */
export function presentArea(el:HTMLElement, recipe:ThemeAreaRecipe, material:ThemeMaterial|undefined, moving:boolean) {
  const attrs = { 'data-kl-optical':recipe.opticalStyle, 'data-kl-text':recipe.textStyle, 'data-kl-numbers':recipe.numberStyle,
    'data-kl-icons':recipe.iconStyle, 'data-kl-treatment':recipe.treatment, 'data-kl-finish':material?.finish,
    'data-kl-auto-glass':recipe.opticalStyle && material ? 'true' : undefined,
    'data-kl-entry':moving ? recipe.entryMotion : undefined }
  for (const [name,value] of Object.entries(attrs)) if (value) el.setAttribute(name,value)
  return () => { for (const name of Object.keys(attrs)) el.removeAttribute(name) }
}

/** CSS anchor positioning follows the focused element through scrolling and layout changes. */
export function presentKeyboardFocus(resolve:(el:HTMLElement)=>ThemeAreaRecipe|undefined, protectedArea:string) {
  let focused:HTMLElement|null=null
  let frame:HTMLElement|undefined
  function clear() {
    focused?.removeAttribute('data-kl-keyboard-focus')
    focused?.style.removeProperty('--kl-keyboard-color')
    focused=null
    frame?.remove()
    frame=undefined
  }
  function update() {
    clear()
    const el=document.activeElement
    if (!(el instanceof HTMLElement) || !el.matches(':focus-visible') || el.closest(protectedArea)) return
    const recipe=resolve(el)
    if (!recipe?.treatment || !['frame','corners','underline'].includes(recipe.treatment)) return
    focused=el
    el.dataset.klKeyboardFocus=recipe.treatment
    if (recipe.color) el.style.setProperty('--kl-keyboard-color',recipe.color)
    if (recipe.treatment !== 'corners') return
    frame=document.createElement('span')
    frame.className='kl-keyboard-corners'
    frame.ariaHidden='true'
    if (recipe.color) frame.style.setProperty('--kl-keyboard-color',recipe.color)
    document.body.append(frame)
  }
  document.addEventListener('focusin',update)
  document.addEventListener('focusout',clear)
  update()
  return () => {
    document.removeEventListener('focusin',update)
    document.removeEventListener('focusout',clear)
    clear()
  }
}
