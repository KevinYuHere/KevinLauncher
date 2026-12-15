import { createElement, Fragment, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ThemePack } from '../src/shared/themePack'
import Segmented from '../src/renderer/src/components/Segmented'
import ThemeParameterSettings from '../src/renderer/src/components/ThemeParameterSettings'
import KevinHudCopySettings from '../src/renderer/src/components/KevinHudCopySettings'

const pack = {
  manifest: { id: 'creators.signal-deck', name: '数据骇客' },
  parameters: [
    {
      scope: 'transition.launch',
      id: 'trajectory',
      name: '启动轨迹',
      kind: 'enum',
      default: 'rain',
      options: [{ value: 'rain', label: '码雨淹没' }],
      bindings: []
    }
  ]
} as unknown as ThemePack

const wrap = (...children: ReactElement[]): string =>
  renderToStaticMarkup(
    createElement(
      'div',
      { 'data-kl-optical': '', 'data-kl-area': 'forms' },
      createElement(Fragment, null, ...children)
    )
  )

/** Segmented measures layout in a layout effect; server rendering has no layout. */
function renderForInspection(...children: ReactElement[]): string {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    return wrap(...children)
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
}

describe('appearance controls in a themed synthetic region', () => {
  it('moves the active segmented option in the rendered markup', () => {
    const html = renderForInspection(
      createElement(Segmented, {
        value: 'b',
        onChange: () => {},
        options: [
          { value: 'a', label: '甲' },
          { value: 'b', label: '乙' }
        ]
      })
    )
    expect(html).toContain('class="segmented"')
    expect(html).toMatch(/data-seg="b"[^>]*data-active="true"/)
    expect(html).toMatch(/data-seg="a"[^>]*data-active="false"/)
    expect(html.match(/data-active="true"/g)).toHaveLength(1)
  })

  it('renders the launch-trajectory parameter and copy panel with the square targets', () => {
    const params = createElement(ThemeParameterSettings, {
      pack,
      scope: 'transition.launch',
      values: { trajectory: 'rain' },
      onChange: async () => {}
    })
    const copy = createElement(KevinHudCopySettings, {
      appName: '原神',
      category: '壁纸',
      panelId: 'copy-wallpaper',
      state: {
        open: true,
        loading: false,
        error: '',
        sources: [{ id: 'genshin', name: '原神' }],
        selectedId: 'genshin',
        notice: ''
      },
      actions: {
        onToggle: () => {},
        onSelect: () => {},
        onReload: () => {},
        onApply: () => {}
      }
    })
    const html = renderForInspection(params, copy)
    expect(html).toContain('class="theme-parameters"')
    expect(html).toContain('class="theme-param-panel"')
    expect(html).toContain('data-parameter-id="trajectory"')
    expect(html).toContain('启动轨迹')
    expect(html).toContain('class="kh-copy-head"')
    expect(html).toContain('class="kh-copy-body"')
    expect(html).toContain('选一套已经调好的设置应用到「原神」')
    expect(html).toContain('来源应用')
  })
})
