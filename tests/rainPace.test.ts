import { describe, expect, it } from 'vitest'
import {
  RAIN_PACE_BASE_SPEED,
  RAIN_PACE_FRONT_RAMP_MS_PER_PX,
  RAIN_PACE_FRONT_START_SPAN,
  RAIN_PACE_MAX_FRONT_MS,
  RAIN_PACE_MIN_FRONT_MS,
  RAIN_PACE_SPEED_CAP,
  RAIN_PACE_SPEED_FLOOR,
  rainPaceCharacterSpeed,
  rainPaceFrontDuration,
  rainPaceSpan,
  rainPaceSpeedMultiplier,
  rainPaceSweepDuration
} from '../src/renderer/src/theme/rainPace'
import {
  RAIN_FRONT_LAYER,
  RAIN_SPEEDS
} from '../src/renderer/src/theme/signalField'

describe('code-rain span pace', () => {
  it('bases every speed on the public ambience foreground speed', () => {
    expect(RAIN_PACE_BASE_SPEED).toBe(RAIN_SPEEDS[RAIN_FRONT_LAYER])
    expect(RAIN_PACE_BASE_SPEED).toBe(118)
    expect(RAIN_PACE_SPEED_FLOOR).toBe(1)
    expect(RAIN_PACE_SPEED_CAP).toBe(2.5)
    expect(rainPaceCharacterSpeed(138)).toBeCloseTo(118, 6)
    expect(rainPaceCharacterSpeed(1600)).toBeCloseTo(295, 6)
  })

  it('takes the real motion-axis span for all four directions', () => {
    expect(rainPaceSpan('right', 138, 54)).toBe(138)
    expect(rainPaceSpan('left', 138, 54)).toBe(138)
    expect(rainPaceSpan('down', 138, 900)).toBe(900)
    expect(rainPaceSpan('up', 138, 900)).toBe(900)
    expect(rainPaceSpan('right', Number.NaN, 54)).toBe(0)
    expect(rainPaceSpan('down', 138, Number.POSITIVE_INFINITY)).toBe(0)
    expect(rainPaceSpan('down', 138, -20)).toBe(0)
  })

  it('is monotonic, never below the ambience base and never above the cap', () => {
    const spans = [0, 48, 138, 160, 200, 240, 360, 448, 640, 900, 1150, 1200, 1600, 1920, 2400]
    let previous = 0
    for (const span of spans) {
      const multiplier = rainPaceSpeedMultiplier(span)
      expect(multiplier).toBeGreaterThanOrEqual(previous)
      expect(multiplier).toBeGreaterThanOrEqual(RAIN_PACE_SPEED_FLOOR)
      expect(multiplier).toBeLessThanOrEqual(RAIN_PACE_SPEED_CAP)
      previous = multiplier
    }
    // A short launch button / HUD keeps the calm foreground base; wide pages and
    // tall launch screens accelerate smoothly to the cap instead of a fixed 2.4x.
    expect(rainPaceSpeedMultiplier(138)).toBe(1)
    expect(rainPaceSpeedMultiplier(160)).toBe(1)
    expect(rainPaceSpeedMultiplier(1600)).toBe(2.5)
    expect(rainPaceSpeedMultiplier(2400)).toBe(2.5)
    expect(rainPaceSpeedMultiplier(448)).toBeGreaterThan(1.1)
    expect(rainPaceSpeedMultiplier(448)).toBeLessThan(1.2)
    expect(rainPaceSpeedMultiplier(900)).toBeGreaterThan(1.7)
    expect(rainPaceSpeedMultiplier(900)).toBeLessThan(1.85)
    expect(rainPaceSpeedMultiplier(1150)).toBeGreaterThan(2.1)
    expect(rainPaceSpeedMultiplier(1150)).toBeLessThan(2.2)
    expect(rainPaceSpeedMultiplier(Number.NaN)).toBe(1)
  })

  it('keeps the short front from flashing and caps the long front', () => {
    expect(RAIN_PACE_MIN_FRONT_MS).toBe(320)
    expect(RAIN_PACE_MAX_FRONT_MS).toBe(900)
    expect(RAIN_PACE_FRONT_START_SPAN).toBe(138)
    expect(rainPaceFrontDuration(0)).toBe(320)
    expect(rainPaceFrontDuration(138)).toBe(320)
    expect(rainPaceFrontDuration(NaN)).toBe(320)
    expect(rainPaceFrontDuration(1600)).toBe(900)
    expect(rainPaceFrontDuration(2400)).toBe(900)
    let previous = 0
    for (const span of [0, 138, 240, 448, 640, 900, 1150, 1600, 1920]) {
      const duration = rainPaceFrontDuration(span)
      expect(duration).toBeGreaterThanOrEqual(previous)
      expect(duration).toBeGreaterThanOrEqual(RAIN_PACE_MIN_FRONT_MS)
      expect(duration).toBeLessThanOrEqual(RAIN_PACE_MAX_FRONT_MS)
      previous = duration
    }
    expect(rainPaceFrontDuration(240)).toBeCloseTo(
      320 + (240 - 138) * RAIN_PACE_FRONT_RAMP_MS_PER_PX,
      6
    )
  })

  it('never shortens an authored duration and lifts a too-short front', () => {
    // A caller's longer authored time wins; the pace only prevents a flash.
    expect(rainPaceSweepDuration(1150, 1000)).toBe(1150)
    expect(rainPaceSweepDuration(2000, 400)).toBe(2000)
    expect(rainPaceSweepDuration(100, 138)).toBe(320)
    expect(rainPaceSweepDuration(100, 900)).toBeCloseTo(rainPaceFrontDuration(900), 6)
    expect(rainPaceSweepDuration(100, 900)).toBeGreaterThan(100)
    expect(rainPaceSweepDuration(Number.NaN, 448)).toBe(rainPaceFrontDuration(448))
    expect(rainPaceSweepDuration(-5, 448)).toBe(rainPaceFrontDuration(448))
    expect(rainPaceSweepDuration(0, 138)).toBe(320)
  })
})
