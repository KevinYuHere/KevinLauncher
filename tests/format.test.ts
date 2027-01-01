import { describe, expect, it } from 'vitest'
import { drawAxisTicks, errorReason, failureText, formatPhotoTime, formatPlayTime, playTimeParts, probabilityScale } from '../src/renderer/src/format'

it('shows the local photo time in a fixed-width caption', () => {
  expect(formatPhotoTime(new Date(2026, 0, 5, 8, 7, 6).getTime())).toBe('2026/01/05 08:07')
  expect(formatPhotoTime(new Date(2026, 11, 31, 23, 59).getTime())).toBe('2026/12/31 23:59')
  expect(formatPhotoTime(NaN)).toBe('时间未知')
})

describe('renderer error reasons', () => {
  it('unwraps Electron IPC errors and leading Error labels', () => {
    const error = new Error("Error invoking remote method 'gallery:list': Error: 截图目录不可用")
    expect(errorReason(error)).toBe('截图目录不可用')
    expect(failureText(error, '读取截图目录失败。')).toBe('读取截图目录失败。 详情：截图目录不可用')
  })

  it('reuses a data error message without its code or IPC wrapper', () => {
    const error = new Error("Error invoking remote method 'config:save': Error: [SAVE_FAILED] 配置保存失败")
    expect(errorReason(error)).toBe('配置保存失败')
  })

  it('omits an empty reason instead of printing undefined or null', () => {
    const empty = new Error("Error invoking remote method 'update:check': Error: ")
    expect(errorReason(empty)).toBe('')
    expect(failureText(empty, '检查更新失败。')).toBe('检查更新失败。')
    expect(failureText(null, '读取失败。')).toBe('读取失败。')
    expect(failureText(undefined, '读取失败。')).toBe('读取失败。')
  })
})

describe('launcher statistics', () => {
  it.each([
    [0, '0', '分钟'], [1, '1', '分钟'], [89, '1', '分钟'], [90, '2', '分钟'],
    [3599, '60', '分钟'], [3600, '1.0', '小时'], [5400, '1.5', '小时'], [36_000_000, '10000.0', '小时']
  ] as const)('formats %i s consistently in cards and inline', (seconds, value, unit) => {
    expect(playTimeParts(seconds)).toEqual([value, unit])
    expect(formatPlayTime(seconds)).toBe(value + ' ' + unit)
  })

  it('never clips the peak of a discrete distribution', () => {
    expect(probabilityScale(0)).toBe(1)
    expect(probabilityScale(.078)).toBeCloseTo(.08)
    for (const peak of [.0000000234, .00018, .0031, .0081, .04, .125, .216, .582, .91, .999999, 1]) {
      expect(probabilityScale(peak)).toBeGreaterThanOrEqual(peak)
      expect(probabilityScale(peak)).toBeLessThanOrEqual(1)
    }
  })

  it('places legible whole-pull ticks at both endpoints without duplicating short ranges', () => {
    expect(drawAxisTicks(0, 3)).toEqual([0])
    expect(drawAxisTicks(1, 6)).toEqual([0, 1])
    expect(drawAxisTicks(119, 5)).toEqual([0, 20, 40, 60, 80, 100, 119])
    for (const last of [2, 3, 5, 11, 14, 90, 121, 180, 353, 720, 2456, 10000]) {
      for (const count of [3, 5, 6]) {
        const ticks = drawAxisTicks(last, count)
        expect(ticks[0]).toBe(0)
        expect(ticks.at(-1)).toBe(last)
        expect(ticks.every(Number.isInteger)).toBe(true)
        for (let i = 1; i < ticks.length; i++) {
          expect(ticks[i] - ticks[i - 1]).toBeGreaterThanOrEqual(last / count * .71)
        }
      }
    }
  })
})
