/**
 * Concentric corner radii for decorations that are inset by a host border.
 *
 * A decoration positioned at `inset: 0` starts at the host's padding box while
 * the host's visible corner is its border box. Re-using the host's outer radius
 * therefore leaves two non-concentric arcs ("a big corner around a small
 * corner") and lets the glass show as a crescent at the corner. The decoration
 * must use `outer radius − border width` on each side.
 */

export interface CornerRadii {
  topLeft: number
  topRight: number
  bottomRight: number
  bottomLeft: number
}

export interface BorderWidths {
  top: number
  right: number
  bottom: number
  left: number
}

/** Per-corner inner radius; an asymmetric border uses the wider adjacent side. */
export function innerCornerRadii(outer: CornerRadii, border: BorderWidths): CornerRadii {
  return {
    topLeft: Math.max(0, outer.topLeft - Math.max(border.top, border.left)),
    topRight: Math.max(0, outer.topRight - Math.max(border.top, border.right)),
    bottomRight: Math.max(0, outer.bottomRight - Math.max(border.bottom, border.right)),
    bottomLeft: Math.max(0, outer.bottomLeft - Math.max(border.bottom, border.left))
  }
}

/** Parse one computed radius (`14px`, `0px`, `50%`). Percentages are not px. */
export function parseRadiusPx(value: string): number | null {
  const text = String(value ?? '').trim()
  if (!text.endsWith('px')) return null
  const number = Number.parseFloat(text)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function radiusCss(radii: CornerRadii): string {
  return `${radii.topLeft}px ${radii.topRight}px ${radii.bottomRight}px ${radii.bottomLeft}px`
}
