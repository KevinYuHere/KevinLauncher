import { readFileSync } from 'node:fs'
import postcss, { type Declaration, type Root, type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'

const css = () => readFileSync('src/renderer/src/theme/signalOptics.css', 'utf8')
const rules = (text: string) => [...text.matchAll(/[^{}]+\{[^{}]*\}/g)].map(match => match[0])
const decl = (rule: Rule, prop: string): string | undefined =>
  rule.nodes.find((node): node is Declaration => node.type === 'decl' && node.prop === prop)?.value
const findRule = (root: Root, selector: string, required = ''): Rule | undefined =>
  root.nodes.find(
    (node): node is Rule =>
      node.type === 'rule' && node.selector.includes(selector) && node.selector.includes(required)
  )

describe('Signal Deck generic controls', () => {
  it('parses as a valid stylesheet', () => {
    const root = postcss.parse(css())
    expect(root.nodes.length).toBeGreaterThan(5)
  })

  it('is loaded through the shared area runtime instead of a parallel control implementation', () => {
    const runtime = readFileSync('src/renderer/src/theme/areaPresentation.ts', 'utf8')
    const composition = readFileSync('src/renderer/src/theme/packRuntime.tsx', 'utf8')
    expect(runtime).toContain("import './signalOptics.css'")
    expect(composition).toContain("from './areaPresentation'")
    expect(composition).toContain('presentArea(el,recipe')
  })

  it('keeps the one bright bar at the whole segmented control, not on the moving option', () => {
    const all = css()
    const list = rules(all)
    const control = list.find(rule =>
      rule.includes("[data-kl-area='segmented']") && rule.includes('inset 2px 0 0'))
    expect(control).toBeDefined()
    expect(control).toContain('linear-gradient')
    expect(control).not.toContain('.seg-thumb')
    expect(control).not.toContain("[data-active='true']")
    // The moving thumb still owns the ordinary selected background.
    for (const rule of list) {
      if (!rule.includes('.seg-thumb')) continue
      expect(rule).not.toContain('inset 2px 0 0')
    }
  })

  it('gives dropdowns, inputs, buttons and selects only the left inward light', () => {
    const all = css()
    const control = rules(all).find(rule =>
      rule.includes('.select-trigger') && rule.includes('inset 2px 0 0'))
    expect(control).toBeDefined()
    for (const selector of ['.btn', '.input', '.select', '.select-trigger']) {
      expect(control).toContain(selector)
    }
    expect(control).toContain('border-color: transparent !important')
    expect(control).toContain('inset 10px 0 18px -12px')
    // No whole-control box-shadow/border fallback on the other edges.
    expect(control).not.toMatch(/inset 0 0 0 1px/)
    expect(control).not.toMatch(/0 0 0 2px/)
  })

  it('cleans duplicated option and row strokes without moving the panel light', () => {
    const all = css()
    const list = rules(all)
    const option = list.find(rule => rule.includes('.select-option.active'))
    expect(option).toBeDefined()
    expect(option).toContain('background-image: none !important')
    expect(option).toContain('box-shadow: none !important')
    const row = list.find(rule => rule.includes('.settings-row'))
    expect(row).toBeDefined()
    expect(row).toContain('border-bottom-color: transparent !important')
    const panel = list.find(rule =>
      rule.includes("[data-kl-area='dropdowns']") && rule.includes('inset 2px 0 0'))
    expect(panel).toBeDefined()
    expect(panel).not.toMatch(/box-shadow:[^;]*\b0 16px 40px/)
    const layer = list.find(rule => rule.includes('.wp-region-layer'))
    expect(layer).toBeDefined()
    expect(layer).toContain('inset 2px 0 0')
  })

  it('keeps one perceivable keyboard focus indicator', () => {
    const all = css()
    const focus = rules(all).filter(rule => rule.includes(':focus-visible'))
    expect(focus.length).toBeGreaterThan(0)
    expect(focus.some(rule => rule.includes('--focus-source: var(--hk-glow)') &&
      rule.includes('outline: 2px solid var(--focus-ink, var(--hk-glow))'))).toBe(true)
    expect(all).not.toMatch(/:focus-visible[^{]*\{[^}]*outline:\s*none/)
  })

  it('does not leak the generic treatment into the home, game bar or HUD glow', () => {
    const all = css()
    const list = rules(all)
    expect(all).not.toMatch(/khud|kevin-hud/i)
    const generic = list.find(rule =>
      rule.includes('.select-trigger') && rule.includes('inset 2px 0 0'))
    expect(generic).toContain(':not(.home *)')
    expect(generic).toContain(':not(.games-wrap *)')
    expect(generic).not.toMatch(/home-info|game-chip|game-add|games-toggle|start-btn|rail-item/)
    const segmented = list.find(rule =>
      rule.includes("[data-kl-area='segmented']") && rule.includes('inset 2px 0 0'))
    expect(segmented).not.toMatch(/home-info|game-chip|game-add|games-toggle|start-btn/)
  })

  it('squares the inner appearance surfaces through the area radius token', () => {
    const inner = rules(css())
      .map(rule => rule.replace(/\/\*[\s\S]*?\*\//g, '').trim())
      .find(rule => rule.includes('.theme-param-panel') && rule.includes('var(--kl-radius'))
    expect(inner).toBeDefined()
    for (const selector of [
      '.theme-param-panel',
      '.theme-param-surface',
      '.depth-settings',
      '.wl-thumb',
      '.kh-copy .collapse-head',
      '.kh-copy-head',
      '.kh-copy-body',
      '.settings-color-panel',
      '.color-editor .react-colorful',
      '.appearance-effect-preview'
    ]) {
      expect(inner).toContain(selector)
    }
    expect(inner).toContain('border-radius: var(--kl-radius, 0px) !important')
    // Theme mixing applies only where the Signal Deck recipe owns the host.
    expect(inner).toMatch(/^\[data-kl-optical\]/)
    // Do not flatten semantic circles, HUD capsules/avatars or user modules.
    expect(inner).not.toMatch(/avatar|game-chip|game-avatar|khud|kevin-hud|rail-item|start-btn|home-module/)
  })

  it('breathes the launch key left light between two visible levels', () => {
    const root = postcss.parse(css())
    const breathe = root.nodes.find(
      (node): node is Rule =>
        node.type === 'rule' &&
        node.selector.includes(
          "[data-kl-area='launchButton'].start-btn > .kl-ornament > :is(.surface, .rim)"
        ) &&
        decl(node, 'animation')?.startsWith('kl-start-left-breathe') === true
    )
    expect(breathe).toBeDefined()
    expect(decl(breathe!, 'animation')).toBe('kl-start-left-breathe 2.2s ease-in-out infinite')
    expect(breathe!.selector).not.toContain('.facet')
    // Only opacity changes; the normal edge is not blurred or recoloured as a whole.
    expect(
      breathe!.nodes
        .filter((node): node is Declaration => node.type === 'decl')
        .map((node) => node.prop)
        .sort()
    ).toEqual(['animation'])
    expect(breathe!.toString()).not.toMatch(/filter|backdrop|box-shadow/)

    const keyframes = root.nodes.find(
      (node) => node.type === 'atrule' && node.name === 'keyframes' && node.params === 'kl-start-left-breathe'
    )
    expect(keyframes).toBeDefined()
    const frames = new Map<string, string>()
    if (keyframes?.type !== 'atrule') throw new Error('missing breathing keyframes')
    for (const frame of keyframes.nodes ?? []) {
      if (frame.type !== 'rule') continue
      expect(frame.nodes.filter((node) => node.type === 'decl').map((node) => node.prop)).toEqual([
        'opacity'
      ])
      frames.set(frame.selector.replace(/\s+/g, ''), decl(frame, 'opacity') ?? '')
    }
    expect(frames.get('0%,100%')).toBe('0.8')
    expect(frames.get('50%')).toBe('1')
    const floor = Number(frames.get('0%,100%'))
    const peak = Number(frames.get('50%'))
    // The floor stays high enough to read in a dark scene, but leaves enough
    // range for the new wide halo to visibly breathe.
    expect(floor).toBeGreaterThan(0.72)
    expect(floor).toBeGreaterThanOrEqual(0.78)
    expect(floor).toBeLessThanOrEqual(0.82)
    expect(peak).toBe(1)
    expect(peak - floor).toBeGreaterThanOrEqual(0.18)
    expect(peak - floor).toBeLessThanOrEqual(0.22)
  })

  it('paints one saturated left line above material layers instead of a white ring', () => {
    const root = postcss.parse(css())
    const launch = root.nodes.find(
      (node): node is Rule =>
        node.type === 'rule' &&
        node.selector.includes("[data-kl-area='launchButton'].start-btn") &&
        decl(node, '--hk-edge') !== undefined
    )
    expect(launch).toBeDefined()
    // Both values come from the live accent itself: hue and chroma are kept,
    // only the OKLCH lightness is raised to a luminous floor. The peak is not
    // a second white mix, so a custom accent keeps its colour at full strength.
    expect(decl(launch!, '--hk-edge')).toBe(
      'oklch(from var(--hk-core) max(l, 0.8) c h)'
    )
    expect(decl(launch!, '--hk-edge-peak')).toBe(
      'oklch(from var(--hk-core) max(l, 0.84) c h)'
    )
    for (const value of [decl(launch!, '--hk-edge')!, decl(launch!, '--hk-edge-peak')!]) {
      expect(value).toContain('var(--hk-core)')
      expect(value).not.toMatch(/white|--hk-glow|#[0-9a-f]{3,8}/i)
    }
    // The recipe's 1px lit outline is not a second ring: only the left line.
    expect(launch!.toString()).toContain('border-color: transparent !important')
    // The label's existing declaration and stacking are untouched.
    expect(decl(launch!, 'color')).toBe('var(--chrome-fg)')
    const packs = readFileSync('src/renderer/src/theme/themePacks.css', 'utf8')
    expect(packs).toMatch(/\[data-kl-area='launchButton'\] > \.kl-ornament\s*\{[^}]*z-index:\s*0/)
    expect(packs).toMatch(/\[data-kl-area='launchButton'\] \.start-label\s*\{[^}]*z-index:\s*2/)

    const rim = findRule(root, "start-btn > .kl-ornament > .rim")
    const surface = findRule(root, "start-btn > .kl-ornament > .surface")
    for (const rule of [rim, surface]) {
      expect(rule).toBeDefined()
      expect(rule!.toString()).toMatch(/var\(--hk-edge/)
      expect(rule!.toString()).not.toMatch(/#[0-9a-f]{3,8}/i)
      // No whole-button outer shadow or blur was added to the breathing layers.
      expect(rule!.toString()).not.toMatch(/box-shadow|filter|backdrop/)
      expect(rule!.toString()).not.toMatch(/white|--hk-glow/i)
    }
    // The material texture/facet/canvas layers are appended after surface and
    // rim. Positive z-index inside the ornament's isolation keeps the edge
    // light above them; the label and rain are siblings outside that context.
    expect(decl(surface!, 'z-index')).toBe('1')
    expect(decl(rim!, 'z-index')).toBe('2')
    expect(rim!.toString()).toContain('border: 0 !important')
    expect(decl(rim!, 'background-size')).toBe('2px 100%')
    expect(decl(rim!, 'background-position')).toBe('left center')
    expect(rim!.toString()).toContain('var(--hk-edge) 18%')
    expect(rim!.toString()).toContain('var(--hk-edge-peak) 46%')
    expect(rim!.toString()).toContain('var(--hk-edge-peak) 58%')
    // Three static inward layers: a narrow bleed, a mid falloff and a wide
    // low-alpha halo. All are left-to-right; none covers the whole button.
    const halo = decl(surface!, 'background-image') ?? ''
    expect((halo.match(/linear-gradient\(/g) ?? []).length).toBe(3)
    expect((halo.match(/90deg/g) ?? []).length).toBe(3)
    expect(halo).toContain('var(--hk-edge-peak) 92%')
    expect(halo).toContain('var(--hk-edge) 68%')
    expect(halo).toContain('transparent 26%')
    expect(halo).toContain('var(--hk-edge) 54%')
    expect(halo).toContain('var(--hk-edge) 38%')
    expect(halo).toContain('transparent 52%')
    expect(halo).toContain('var(--hk-core) 34%')
    expect(halo).toContain('var(--hk-core) 20%')
    expect(halo).toContain('var(--hk-core) 7%')
    expect(halo).toContain('transparent 84%')
    expect(halo).not.toMatch(/#[0-9a-f]{3,8}/i)
    expect(halo).not.toMatch(/radial-gradient|conic-gradient|white/)
    expect(decl(surface!, 'opacity')).toBe('1')
  })

  it('keeps the breathing below the beta8 hover rain and bright when motion is static', () => {
    const all = css()
    const root = postcss.parse(all)
    const rim = findRule(root, "start-btn > .kl-ornament > .rim")
    const surface = findRule(root, "start-btn > .kl-ornament > .surface")
    for (const rule of [rim, surface]) {
      expect(rule).toBeDefined()
      expect(rule!.toString()).not.toMatch(/#[0-9a-f]{3,8}/i)
    }
    // All inward layers travel left-to-right; no second edge on another side.
    expect(surface!.toString()).toContain('transparent 26%')
    expect(surface!.toString()).toContain('transparent 52%')
    expect(surface!.toString()).toContain('transparent 84%')
    expect(surface!.toString()).toContain('90deg')
    expect(rim!.toString()).toContain('left center')

    // Beta8's hover rain and its existing sweep suppression stay untouched.
    expect(all).toContain('.kl-start-rain')
    expect(all).toMatch(/\.start-btn:has\(> \.kl-start-rain\)::after\s*\{[^}]*display:\s*none/)
    expect(all).not.toContain('btnFlow')
    expect(all).toMatch(/\.kl-start-rain\s*\{[^}]*z-index:\s*0/)

    // Paused and reduced motion keep the bright floor instead of freezing a dim
    // frame. Disabled is excluded from that floor and stays visibly dimmed even
    // while the launcher is paused or motion is reduced.
    expect(all).toMatch(
      /html\[data-visual-paused\][\s\S]*?start-btn:not\(:disabled\) > \.kl-ornament > :is\(\.surface, \.rim\)\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*1/
    )
    expect(all).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?start-btn:not\(:disabled\) > \.kl-ornament > :is\(\.surface, \.rim\)\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*1/
    )
    expect(all).toMatch(
      /start-btn:disabled > \.kl-ornament > :is\(\.surface, \.rim\)\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*0\.7/
    )
    expect(all).not.toMatch(/start-btn:disabled[^{]*\{[^}]*opacity:\s*1/)
    expect(all).not.toMatch(/start-btn[^{]*:focus-visible[^{]*\{[^}]*outline:\s*none/)
  })

  it('keeps the affected panels inside the settings action at narrow widths', () => {
    const packs = readFileSync('src/renderer/src/theme/themePacks.css', 'utf8')
    const main = readFileSync('src/renderer/src/assets/main.css', 'utf8')
    const hud = readFileSync('src/renderer/src/assets/kevin-hud-settings.css', 'utf8')
    expect(packs).toMatch(/\.theme-param-panel\s*\{[^}]*min-width:\s*0/s)
    expect(packs).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.theme-param-panel\.with-surface\s*\{[^}]*minmax\(0,\s*1fr\)/s)
    expect(packs).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.appearance-wallpaper \.wl-row\s*\{[^}]*minmax\(0,\s*1fr\)/s)
    expect(main).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.page \.settings-action,[\s\S]*?\{[^}]*max-width:\s*100%/s)
    expect(hud).toMatch(/\.kh-copy-head\s*\{[^}]*flex-wrap:\s*wrap/s)
    expect(hud).toMatch(/\.kh-copy-main\s*\{[^}]*min-width:\s*0/s)
    expect(hud).toMatch(/\.kh-copy-status\s*\{[^}]*min-width:\s*0/s)
  })
})
