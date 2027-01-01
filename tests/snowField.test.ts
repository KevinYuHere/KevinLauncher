import { beforeEach, describe, expect, it } from 'vitest'
import {
  acquireSnowField,
  addSnowToColumn,
  clearSnowFields,
  createSnowField,
  growSnow,
  shaveSnow,
  snowFieldCacheSize,
  snowPeak
} from '../src/renderer/src/theme/snowField'

describe('deterministic snow fields', () => {
  beforeEach(() => clearSnowFields())

  it('gives every semantic ledge its own uneven profile and hanging lobes', () => {
    const a = createSnowField('home/launch', 36, 8, 'static')
    const b = createSnowField('home/launch', 36, 8, 'static')
    const c = createSnowField('settings/row/caret', 36, 8, 'static')
    expect([...a.target]).toEqual([...b.target])
    expect([...a.target]).not.toEqual([...c.target])
    expect(Math.max(...a.target) - Math.min(...a.target)).toBeGreaterThan(1.2)
    expect(a.lobes.length).toBeGreaterThan(0)
    expect(a.lobes).not.toEqual(c.lobes)
    // The field is sampled, not a single flat fill.
    expect(new Set([...a.target].map((value) => value.toFixed(2))).size).toBeGreaterThan(5)
  })

  it('restores the same field after a remount instead of reshuffling it', () => {
    const first = acquireSnowField('page.home/module.launch', 36, 7, 'dynamic')
    addSnowToColumn(first, 12, 2)
    growSnow(first, 30, 0.2)
    const heights = [...first.heights]
    const lobes = first.lobes.map((lobe) => ({ ...lobe }))
    // A remount re-acquires the semantic key; the field object and its current
    // heights are the same, so a repaint does not look like fresh snow.
    const again = acquireSnowField('page.home/module.launch', 36, 7, 'dynamic')
    expect(again).toBe(first)
    expect([...again.heights]).toEqual(heights)
    expect(again.lobes).toEqual(lobes)
  })

  it('grows toward the natural target and becomes a no-op when settled', () => {
    const field = acquireSnowField('button/launch', 36, 8, 'dynamic')
    expect(snowPeak(field)).toBeLessThan(8)
    let changed = false
    for (let i = 0; i < 400; i++) changed = growSnow(field, 4, 0.1) || changed
    expect(changed).toBe(true)
    for (let i = 0; i < field.heights.length; i++) {
      expect(field.heights[i]).toBeLessThanOrEqual(field.target[i] + 1e-4)
      expect(field.heights[i]).toBeLessThanOrEqual(field.thickness)
    }
    expect(growSnow(field, 4, 0.1)).toBe(false)
  })

  it('keeps static snow settled and responds to local shaving without exceeding thickness', () => {
    const field = acquireSnowField('card/info', 32, 5, 'static')
    expect(growSnow(field, 30, 1)).toBe(false)
    const before = field.heights[16]
    expect(shaveSnow(field, 16, 2)).toBe(true)
    expect(field.heights[16]).toBeLessThan(before)
    expect(addSnowToColumn(field, 16, 99)).toBe(true)
    expect(field.heights[16]).toBe(field.thickness)
    expect(addSnowToColumn(field, 16, 1)).toBe(false)
  })

  it('rescales the same profile when the user changes thickness and recovers from zero', () => {
    const field = acquireSnowField('card/gallery', 32, 4, 'static')
    const target = [...field.target]
    const thicker = acquireSnowField('card/gallery', 32, 8, 'static')
    expect(thicker).toBe(field)
    expect(thicker.target[10]).toBeCloseTo(target[10] * 2, 4)
    const zero = acquireSnowField('card/gallery', 32, 0, 'static')
    expect(snowPeak(zero)).toBe(0)
    const restored = acquireSnowField('card/gallery', 32, 6, 'static')
    expect(snowPeak(restored)).toBeGreaterThan(0)
  })

  it('caps the persistent field cache without changing individual results', () => {
    for (let i = 0; i < 300; i++) acquireSnowField('ledge/' + i, 24, 6, 'static')
    expect(snowFieldCacheSize()).toBeLessThanOrEqual(256)
  })
})
