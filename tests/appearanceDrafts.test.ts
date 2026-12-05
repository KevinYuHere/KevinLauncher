import type { ReactElement, ReactNode } from 'react'
import { isValidElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_GLASS_APPEARANCE, type AppEntry, type LauncherSettings } from '@shared/types'
import AppearanceCopySettings from '../src/renderer/src/components/AppearanceCopySettings'
import AppearanceView from '../src/renderer/src/components/AppearanceView'
import { NumericField, RangeRow } from '../src/renderer/src/components/KevinHudRow'
import ParallaxSettingsPanel from '../src/renderer/src/components/ParallaxSettingsPanel'
import KevinHudSettings from '../src/renderer/src/components/KevinHudSettings'
import { normalizeKevinHudConfig, type KevinHudConfig, type KevinHudFrame } from '@shared/kevinHud'
import { KEVIN_HUD_ANNOUNCE_MS, KevinHudLifecycle } from '../src/main/services/kevinHudLifecycle'

const lifecycle = vi.hoisted(() => {
  type Effect = () => void | (() => void)
  interface Slot {
    value?: unknown
    deps?: readonly unknown[]
    cleanup?: void | (() => void)
  }
  function mount() {
    let index = 0
    const slots: Slot[] = []
    let effects: (() => void)[] = []
    return {
      slot: () => (slots[index++] ??= {}),
      defer: (effect: () => void) => effects.push(effect),
      unmount: () => { for (const slot of slots) slot.cleanup?.() },
      render<T>(component: () => T): T {
        index = 0
        effects = []
        current = this
        const tree = component()
        for (const run of effects) run()
        return tree
      }
    }
  }
  let current: ReturnType<typeof mount>
  const effect = (run: Effect, deps?: readonly unknown[]) => {
    const slot = current.slot()
    if (deps && slot.deps?.length === deps.length && deps.every((dep, i) => Object.is(dep, slot.deps?.[i]))) return
    slot.deps = deps
    current.defer(() => {
      slot.cleanup?.()
      slot.cleanup = run()
    })
  }
  return {
    mount,
    effect,
    memo: (fn: () => unknown, deps: readonly unknown[]) => {
      const slot = current.slot()
      if (!slot.deps || deps.length !== slot.deps.length || deps.some((dep, i) => !Object.is(dep, slot.deps![i]))) {
        slot.deps = deps
        slot.value = fn()
      }
      return slot.value
    },
    ref: (value: unknown) => (current.slot().value ??= { current: value }),
    state: (value: unknown) => {
      const slot = current.slot()
      if (!('value' in slot)) slot.value = typeof value === 'function' ? value() : value
      return [slot.value, (next: unknown) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next
      }]
    }
  }
})

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useCallback: (fn: unknown, deps: readonly unknown[]) => lifecycle.memo(() => fn, deps),
  useMemo: lifecycle.memo,
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useEffect: lifecycle.effect,
  useLayoutEffect: lifecycle.effect,
  useRef: lifecycle.ref,
  useState: lifecycle.state
}))

function find(node: ReactNode, match: (element: ReactElement) => boolean): ReactElement | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = find(child, match)
      if (result) return result
    }
  }
  if (!isValidElement(node)) return
  if (match(node)) return node
  return find(node.props.children, match)
}

function app(id: string, entries = ['a', 'b']): AppEntry {
  return {
    id,
    name: id,
    autoTheme: true,
    glass: { ...DEFAULT_GLASS_APPEARANCE },
    wallpapers: entries.map((name) => ({ name, id: name, file: `${name}.png` })),
    wallpaperIndex: 0,
    launchEffect: 'none',
    updatedAt: '2026-12-02T10:00:00.000Z'
  } as AppEntry
}

const noop = () => {}
const props = {
  launcher: { themeAreas: {} } as LauncherSettings,
  fonts: [],
  onBack: noop,
  onPickIcon: noop,
  onResetIcon: noop,
  onPickLauncherIcon: noop,
  onClearLauncherIcon: noop,
  onSetLauncherFont: noop,
  onSetBehavior: noop,
  onSetLaunchEffect: noop,
  onSetClickEffect: noop,
  onSetAmbience: noop,
  onPreviewLaunchEffect: noop,
  onWallpaperAdd: noop,
  onWallpaperRemove: noop,
  onWallpaperReorder: noop,
  onWallpaperSettings: noop,
  onWallpaperSelect: noop,
  onWallpaperView: noop,
  onBgTuning: noop
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('appearance edit ownership', () => {
  it.each(['open', 'dismiss', 'remount'] as const)('keeps the running game HUD edit across %s', async boundary => {
    vi.useFakeTimers()
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }))
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
    const id = 'game-' + boundary
    let saved = normalizeKevinHudConfig({ positionMode: 'custom', x: 81, y: 63, anchor: 'right', metrics: [] })
    const frames: KevinHudFrame[] = []
    const runtime = new KevinHudLifecycle({
      window: { show: f => { frames.push(f) }, update: f => { frames.push(f) }, retract: noop, hide: noop },
      runtime: { list: () => [{ key: id, confirmed: true }], subscribe: () => noop },
      sampler: { sample: () => null },
      shell: { waitForMainWindowCollapse: async () => {}, restoreLauncher: noop },
      hotkeys: { register: () => noop }
    })
    let editor = lifecycle.mount()
    let delayNext = boundary === 'remount'
    let release!: () => void
    const slowReply = new Promise<void>(resolve => { release = resolve })
    try {
      runtime.commitLaunch(runtime.prepareLaunch({ runtimeKey: id, appName: id, config: saved })!)
      await vi.advanceTimersByTimeAsync(KEVIN_HUD_ANNOUNCE_MS)
      expect(runtime.getState()).toMatchObject({ phase: 'monitor', visible: true, preview: false })
      const render = () => editor.render(() => KevinHudSettings({
        appId: id, appName: id, config: saved,
        onSave: async (_id, value) => { saved = value },
        onUpdateLive: async (_id, value) => {
          runtime.updateLive(id, value)
          runtime.updatePreview(value)
          if (delayNext) {
            delayNext = false
            await slowReply
          }
        },
        onPreview: async (_id, value) => { runtime.startPreview({ appName: id, config: value }) },
        onDismissPreview: async () => runtime.dismissPreview()
      }))
      const edit = (mode: KevinHudConfig['positionMode']) =>
        find(render(), e => e.props.name === '位置')!.props.action.props.onChange(mode)
      const button = (title: string) => find(render(), e => e.type === 'button' && e.props.children === title)!
      const openEditor = () => {
        const header = find(render(), e => !!e.props.header)!.props.header
        find(header, e => e.props['aria-controls'] === 'kevin-hud-settings-form')!.props.onClick()
      }
      openEditor()
      if (boundary === 'remount') {
        edit('preset')
        await vi.advanceTimersByTimeAsync(100)
        edit('custom')
        editor.unmount()
        editor = lifecycle.mount()
        openEditor()
        edit('preset')
        await vi.advanceTimersByTimeAsync(100)
        release()
      } else {
        if (boundary === 'open') edit('preset')
        button('预览 HUD').props.onClick()
        await vi.advanceTimersByTimeAsync(0)
        expect(runtime.getState().preview).toBe(true)
        if (boundary === 'dismiss') edit('preset')
        button('结束预览').props.onClick()
      }
      expect(find(render(), e => e.props.name === '水平位置')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(100)
      expect(saved).toMatchObject({ positionMode: 'preset', x: 81, y: 63, anchor: 'right' })
      expect(runtime.getState()).toMatchObject({ phase: 'monitor', visible: true, preview: false })
      expect(frames.at(-1)?.config).toMatchObject({ positionMode: 'preset', x: 81, y: 63, anchor: 'right' })
      edit('custom')
      await vi.advanceTimersByTimeAsync(100)
      expect(frames.at(-1)?.config).toMatchObject({ positionMode: 'custom', x: 81, y: 63, anchor: 'right' })
    } finally {
      release()
      editor.unmount()
      runtime.dispose()
    }
  })

  it('closes only the editor that finished saving and never turns a removed wallpaper into the default target', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const appearance = lifecycle.mount()
    const panel = lifecycle.mount()
    let entry = app('app')
    const render = () => {
      const page = appearance.render(() => AppearanceView({ ...props, entry }))
      const wallpaperPanel = find(page, (element) => element.props.copying !== undefined && element.props.onReorder === noop)!
      const renderPanel = wallpaperPanel.type as (props: unknown) => ReactElement
      return panel.render(() => renderPanel(wallpaperPanel.props))
    }
    const open = (index: number) => {
      const tree = render()
      const sortable = find(tree, (element) => typeof element.props.renderItem === 'function')!
      const row = sortable.props.renderItem(entry.wallpapers[index], index, {})
      find(row, (element) => element.props.children === '2.5D 视差')!.props.onClick()
    }
    const editor = () => find(render(), (element) => element.type === ParallaxSettingsPanel)

    open(0)
    const first = editor()!
    open(1)
    first.props.onClose()
    expect(editor()?.props.wallpaper.id).toBe('b')
    const second = editor()!
    open(1)
    second.props.onClose()
    expect(editor()?.props.wallpaper.id).toBe('b')
    expect(editor()?.key).not.toBe(second.key)
    entry = app('app', ['a'])
    expect(editor()).toBeUndefined()
  })

  it('keeps the first unsaved parameter when switching away and back before the save', async () => {
    vi.useFakeTimers()
    const a = app('a')
    const b = app('b')
    const setGlass = vi.fn(async (_id: string, glass: AppEntry['glass']) => ({ ...a, glass }))
    vi.stubGlobal('window', { setTimeout, clearTimeout, api: { setGlass } })
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', noop)
    const appearance = lifecycle.mount()
    const render = (entry: AppEntry) => appearance.render(() => AppearanceView({ ...props, entry }))
    const change = (tree: ReactNode, name: string, value: number) =>
      find(tree, (element) => element.type === RangeRow && element.props.name === name)!.props.onChange(value)

    change(render(a), '玻璃亮度', 77)
    render(b)
    change(render(a), '玻璃模糊', 24)
    await vi.advanceTimersByTimeAsync(200)
    expect(setGlass).toHaveBeenCalledOnce()
    expect(setGlass).toHaveBeenCalledWith('a', expect.objectContaining({ brightness: 77, blur: 24 }))
  })

  it('keeps the copy lock with the target app while its request is pending', async () => {
    vi.useFakeTimers()
    const a = app('a')
    const b = app('b')
    let complete!: (result: AppEntry) => void
    const copyAppAppearance = vi.fn(() => new Promise<AppEntry>((resolve) => { complete = resolve }))
    const setGlass = vi.fn()
    vi.stubGlobal('window', { setTimeout, clearTimeout, api: { copyAppAppearance, setGlass } })
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', noop)
    const appearance = lifecycle.mount()
    const render = (entry: AppEntry) => appearance.render(() => AppearanceView({ ...props, entry }))
    const glassCopy = (tree: ReactNode) =>
      find(tree, (element) => element.type === AppearanceCopySettings && element.props.group === 'glass')!.props

    const copying = glassCopy(render(a)).copy('b')
    expect(glassCopy(render(b)).copying).toBe(false)
    const pending = render(a)
    expect(glassCopy(pending).copying).toBe(true)
    find(pending, (element) => element.type === RangeRow && element.props.name === '玻璃亮度')!.props.onChange(77)
    await vi.advanceTimersByTimeAsync(200)
    expect(setGlass).not.toHaveBeenCalled()
    expect(copyAppAppearance).toHaveBeenCalledWith('a', 'b', 'glass')
    complete({ ...a, glass: { ...a.glass, brightness: 51 }, updatedAt: '2026-12-02T10:01:00.000Z' })
    await copying
    expect(glassCopy(render(a)).copying).toBe(false)
  })

  it('previews from the existing launch-effect row and keeps its button as the DOM anchor', () => {
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false }),
      setTimeout,
      clearTimeout
    })
    const appearance = lifecycle.mount()
    const setLaunch = vi.fn()
    const play = vi.fn(() => ({ done: new Promise<never>(() => {}) }))
    const entry = { ...app('app'), launchEffect: 'shockwave' as const }
    const page = appearance.render(() => AppearanceView({
      ...props,
      entry,
      onSetLaunchEffect: setLaunch,
      onPreviewLaunchEffect: play
    }))
    const preview = find(page, element =>
      element.type === 'button' &&
      element.props.children === '预览' &&
      String(element.props.className).includes('btn sm ghost')
    )!
    expect(preview.props['aria-label']).toBe('预览启动特效：折射激波')
    expect(preview.props.title).toBe('预览「折射激波」')
    expect(preview.props['data-preview-effect']).toBe('shockwave')
    const anchor = { id: 'launch-preview-anchor' } as unknown as HTMLElement
    const previewRef = (preview as unknown as { ref: { current: HTMLElement | null } }).ref
    previewRef.current = anchor
    preview.props.onClick()
    expect(play).toHaveBeenCalledWith('shockwave', anchor)
    const select = find(page, element => element.props.ariaLabel === '启动特效')!
    select.props.onChange('melt')
    expect(setLaunch).toHaveBeenCalledWith('melt')
    expect(play).toHaveBeenLastCalledWith('melt', anchor)
  })

  it('does not start a launch-effect preview when reduced motion is requested', () => {
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: true }),
      setTimeout,
      clearTimeout
    })
    const appearance = lifecycle.mount()
    const setLaunch = vi.fn()
    const play = vi.fn()
    const entry = { ...app('app'), launchEffect: 'shockwave' as const }
    const page = appearance.render(() => AppearanceView({
      ...props,
      entry,
      onSetLaunchEffect: setLaunch,
      onPreviewLaunchEffect: play
    }))
    const select = find(page, element => element.props.ariaLabel === '启动特效')!
    select.props.onChange('melt')
    expect(setLaunch).toHaveBeenCalledWith('melt')
    expect(play).not.toHaveBeenCalled()
  })

  it('does not write a focused numeric field if it was never edited', () => {
    const numeric = lifecycle.mount()
    const onChange = vi.fn()
    const render = (value: number) => find(numeric.render(() => NumericField({ label: '值', value, min: 0, max: 10, onChange })),
      (element) => element.type === 'input')!.props

    render(2).onFocus()
    render(5).onBlur()
    expect(onChange).not.toHaveBeenCalled()
    expect(render(5).value).toBe('5')
  })
})
