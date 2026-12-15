import { describe, expect, it } from 'vitest'
import { snowLedgeKey } from '../src/renderer/src/theme/snowLedges'

type FakeOptions = {
  attrs?: Record<string, string>
  classes?: string[]
  region?: string
  previous?: FakeElement | null
}

class FakeElement {
  tagName = 'BUTTON'
  id = ''
  className = ''
  previousElementSibling: FakeElement | null = null
  constructor(private readonly options: FakeOptions = {}) {
    this.previousElementSibling = options.previous ?? null
    this.className = (options.classes ?? []).join(' ')
  }
  get classList() {
    return this.options.classes ?? []
  }
  getAttribute(name: string): string | null {
    if (name === 'data-appearance-target') return this.options.attrs?.['data-appearance-target'] ?? null
    return this.options.attrs?.[name] ?? null
  }
  closest(): { getAttribute: (name: string) => string | null } | null {
    if (!this.options.region) return null
    return {
      getAttribute: (name: string) =>
        name === 'data-appearance-target' ? this.options.region ?? null : null
    }
  }
}

const asElement = (value: FakeElement): HTMLElement => value as unknown as HTMLElement

describe('semantic snow ledge keys', () => {
  it('survives hover, pressed, update and selected state classes', () => {
    const base = { attrs: { 'aria-label': '启动' }, region: 'page.home' }
    const idle = asElement(new FakeElement({ ...base, classes: ['start-btn'] }))
    const update = asElement(new FakeElement({ ...base, classes: ['start-btn', 'update'] }))
    const pressed = asElement(new FakeElement({ ...base, classes: ['start-btn', 'selected', 'has-circle'] }))
    expect(snowLedgeKey(update)).toBe(snowLedgeKey(idle))
    expect(snowLedgeKey(pressed)).toBe(snowLedgeKey(idle))
  })

  it('restores the same key on a React remount and differs by semantic role', () => {
    const first = asElement(new FakeElement({
      attrs: { 'aria-label': '启动' },
      classes: ['start-btn'],
      region: 'page.home'
    }))
    const remount = asElement(new FakeElement({
      attrs: { 'aria-label': '启动' },
      classes: ['start-btn'],
      region: 'page.home'
    }))
    const other = asElement(new FakeElement({
      attrs: { 'aria-label': '设置' },
      classes: ['start-btn'],
      region: 'page.home'
    }))
    expect(snowLedgeKey(remount)).toBe(snowLedgeKey(first))
    expect(snowLedgeKey(other)).not.toBe(snowLedgeKey(first))
  })

  it('disambiguates repeated identical controls by a stable sibling ordinal', () => {
    const first = new FakeElement({ classes: ['module-caret'], region: 'page.modules' })
    const second = new FakeElement({
      classes: ['module-caret'],
      region: 'page.modules',
      previous: first
    })
    expect(snowLedgeKey(asElement(second))).not.toBe(snowLedgeKey(asElement(first)))
  })
})
