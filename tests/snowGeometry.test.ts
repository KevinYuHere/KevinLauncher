import { describe, expect, it } from 'vitest'
import {
  axisAlignedTransform,
  parseSnowRadius,
  snowTopSpan,
  type SnowTopShape
} from '../src/renderer/src/theme/snowGeometry'

const shape = (overrides: Partial<SnowTopShape> = {}): SnowTopShape => ({
  width: 138,
  height: 54,
  topLeftRadius: '0px',
  topRightRadius: '0px',
  bottomRightRadius: '0px',
  bottomLeftRadius: '0px',
  ...overrides
})

describe('snow top-edge geometry', () => {
  it('uses the full width of a square-cornered control', () => {
    expect(snowTopSpan(shape({ width: 96, height: 32 }))).toEqual({ left: 0, right: 96, top: 0 })
  })

  it('keeps a pill ledge between its real cap arcs, not 14% of the box', () => {
    const span = snowTopSpan(
      shape({
        topLeftRadius: '999px',
        topRightRadius: '999px',
        bottomRightRadius: '999px',
        bottomLeftRadius: '999px'
      })
    )
    // 54px tall => each cap is a 27px arc; 138 - 27 - 27 = 84px of flat top.
    expect(span?.left).toBeCloseTo(27, 5)
    expect(span?.right).toBeCloseTo(111, 5)
  })

  it('gives an egg/ellipse or a too-narrow capsule no ledge at all', () => {
    const ellipse = shape({
      width: 200,
      height: 100,
      topLeftRadius: '50%',
      topRightRadius: '50%',
      bottomRightRadius: '50%',
      bottomLeftRadius: '50%'
    })
    expect(snowTopSpan(ellipse)).toBeNull()
    const narrow = shape({
      width: 40,
      height: 54,
      topLeftRadius: '999px',
      topRightRadius: '999px',
      bottomRightRadius: '999px',
      bottomLeftRadius: '999px'
    })
    expect(snowTopSpan(narrow)).toBeNull()
  })

  it('honours asymmetric radii and one-axis caps', () => {
    const asymmetric = shape({
      width: 200,
      topLeftRadius: '20px',
      topRightRadius: '40px'
    })
    expect(snowTopSpan(asymmetric)).toEqual({ left: 20, right: 160, top: 0 })
    // Different horizontal/vertical radii still consume horizontal room.
    const oval = shape({
      width: 100,
      height: 60,
      topLeftRadius: '30% 40%',
      topRightRadius: '30% 40%'
    })
    // 30% of 100px each side leaves a 40px flat top.
    expect(snowTopSpan(oval)).toEqual({ left: 30, right: 70, top: 0 })
  })

  it('respects a clipped flat top and rejects pointed clip paths', () => {
    const clipped = snowTopSpan(
      shape({
        clipPath:
          'polygon(7.5% 0%, 99.5% 0%, 100% 70%, 92.5% 100%, 0.5% 100%, 0% 98.2%)'
      })
    )
    expect(clipped?.left).toBeCloseTo(138 * 0.075, 4)
    expect(clipped?.right).toBeCloseTo(138 * 0.995, 4)
    expect(snowTopSpan(shape({ clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }))).toBeNull()
    expect(snowTopSpan(shape({ clipPath: 'circle(50%)' }))).toBeNull()
  })

  it('resolves calc() bevels and plain inset clips, but not rounded insets', () => {
    const bevel = snowTopSpan(
      shape({
        clipPath:
          'polygon(calc(100% - 128px) 0%, calc(100% - 1px) 0%, 100% 8%, 100% 92%, calc(100% - 8px) 100%, 0 100%, 0 8%)'
      })
    )
    expect(bevel).toEqual({ left: 10, right: 137, top: 0 })
    expect(snowTopSpan(shape({ clipPath: 'inset(4px 6px 8px 10px)' }))).toEqual({
      left: 10,
      right: 132,
      top: 4
    })
    expect(snowTopSpan(shape({ clipPath: 'inset(0 round 12px)' }))).toBeNull()
  })

  it('intersects rounded corners with a clipped top instead of spilling over', () => {
    const span = snowTopSpan(
      shape({
        topLeftRadius: '20px',
        topRightRadius: '30px',
        clipPath: 'polygon(10% 0%, 80% 0%, 100% 20%, 0 100%)'
      })
    )
    expect(span?.left).toBe(20)
    // The 30px right cap is narrower than the clip's 80% endpoint (110.4px).
    expect(span?.right).toBe(108)
  })

  it('returns no ledge for a tiny straight line and handles resize proportions', () => {
    expect(
      snowTopSpan(
        shape({
          width: 20,
          height: 54,
          topLeftRadius: '10px',
          topRightRadius: '10px'
        })
      )
    ).toBeNull()
    const wide = snowTopSpan(
      shape({
        width: 400,
        topLeftRadius: '10px',
        topRightRadius: '30px'
      })
    )
    expect(wide).toEqual({ left: 10, right: 370, top: 0 })
    const small = snowTopSpan(
      shape({
        width: 80,
        topLeftRadius: '10px',
        topRightRadius: '30px'
      })
    )
    expect(small).toEqual({ left: 10, right: 50, top: 0 })
  })

  it('parses computed percentage and two-value radii', () => {
    expect(parseSnowRadius('50%', 200, 80)).toEqual({ x: 100, y: 40 })
    expect(parseSnowRadius('10px 20px', 200, 80)).toEqual({ x: 10, y: 20 })
    expect(parseSnowRadius('calc(10px + 3%)', 200, 80)).toBeNull()
  })

  it('accepts translation and axis scale but rejects rotation and skew', () => {
    expect(axisAlignedTransform('none', 'none')).toBe(true)
    expect(axisAlignedTransform('matrix(1,0,0,1,0,-1)', 'none')).toBe(true)
    expect(axisAlignedTransform('matrix(1.025,0,0,1.025,0,0)', 'none')).toBe(true)
    expect(axisAlignedTransform('none', '2deg')).toBe(false)
    expect(axisAlignedTransform('matrix(0.98,0.17,-0.17,0.98,0,0)', 'none')).toBe(false)
  })
})
