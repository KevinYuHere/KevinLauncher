import { isMediaFilename } from './mediaReferences'
import { isVideoFile } from './appEntry'

export type ParallaxMode = 'off' | 'single' | 'smart' | 'pair'
export interface ParallaxSettings {
  mode: ParallaxMode
  foreground: number
  background: number
  horizontal: number
  vertical: number
  reverse: boolean
  tilt: number
  blur: number
  shadow: boolean
  stiffness: number
  damping: number
  returnToCenter: boolean
  breathe: boolean
  breatheAmount?: number
  scale: number
  anchorX: number
  anchorY: number
  locks: { top: boolean; right: boolean; bottom: boolean; left: boolean }
  accent: 'original' | 'foreground'
}
export interface ParallaxLayers {
  front?: string
  back?: string
  mask?: string
}
export interface WallpaperDepth {
  settings?: ParallaxSettings
  layers?: ParallaxLayers
}
export const DEFAULT_PARALLAX: ParallaxSettings = {
  mode: 'off',
  foreground: 24,
  background: -10,
  horizontal: 100,
  vertical: 70,
  reverse: true,
  tilt: 0,
  blur: 0,
  shadow: false,
  stiffness: 115,
  damping: 21,
  returnToCenter: true,
  breathe: false,
  breatheAmount: 8,
  scale: 1,
  anchorX: 0,
  anchorY: 0,
  locks: { top: false, right: false, bottom: true, left: false },
  accent: 'original'
}
export const PARALLAX_RANGES = {
  foreground: [-100, 100],
  background: [-100, 100],
  horizontal: [0, 150],
  vertical: [0, 150],
  tilt: [0, 6],
  blur: [0, 28],
  stiffness: [20, 400],
  damping: [5, 60],
  scale: [0.5, 2],
  anchorX: [-50, 50],
  anchorY: [-50, 50]
} as const
/** A video moves as one decoded surface, even when the application default has two layers. */
export function wallpaperParallax(file: string | undefined, settings: ParallaxSettings = DEFAULT_PARALLAX): ParallaxSettings {
  return isVideoFile(file) && (settings.mode === 'smart' || settings.mode === 'pair')
    ? { ...settings, mode: 'single' }
    : settings
}
export function isParallaxSettings(value: unknown): value is ParallaxSettings {
  if (!value || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  const locks = data.locks as Record<string, unknown> | undefined
  return (
    Object.keys(data).every((key) => Object.hasOwn(DEFAULT_PARALLAX, key)) &&
    ['off', 'single', 'smart', 'pair'].includes(String(data.mode)) &&
    ['original', 'foreground'].includes(String(data.accent)) &&
    ['reverse', 'returnToCenter', 'shadow', 'breathe'].every((key) => typeof data[key] === 'boolean') &&
    (data.breatheAmount === undefined || (typeof data.breatheAmount === 'number' &&
      Number.isFinite(data.breatheAmount) && data.breatheAmount >= 0 && data.breatheAmount <= 20)) &&
    !!locks &&
    ['top', 'right', 'bottom', 'left'].every((key) => typeof locks[key] === 'boolean') &&
    Object.entries(PARALLAX_RANGES).every(([key, [min, max]]) => {
      const n = data[key]
      return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
    })
  )
}

export function parallaxOffsets(settings: ParallaxSettings, x: number, y: number) {
  const direction = settings.reverse ? -1 : 1
  const horizontal = Math.max(-1, Math.min(1, x)) * direction * settings.horizontal / 100
  const vertical = Math.max(-1, Math.min(1, y)) * direction * settings.vertical / 100
  function lock(value: number, near: boolean, far: boolean) {
    return (near && value > 0) || (far && value < 0) ? 0 : value
  }
  return {
    backX: horizontal * settings.background, backY: vertical * settings.background,
    frontX: lock(horizontal * settings.foreground, settings.locks.left, settings.locks.right),
    frontY: lock(vertical * settings.foreground, settings.locks.top, settings.locks.bottom)
  }
}

/** Keep an attached edge past the viewport, including the margin needed during tilt. */
export function foregroundPlacement(settings: ParallaxSettings, width: number, height: number, bleed: number) {
  const fw = Math.max(1, width + 2 * bleed), fh = Math.max(1, height + 2 * bleed)
  const tiltMargin = settings.tilt ? parallaxBleed(width, height, {...settings, foreground: 0, background: 0, blur: 0}) : 0
  const scale = Math.max(settings.scale,
    settings.locks.left && settings.locks.right ? (width + 2 * tiltMargin) / fw : 0,
    settings.locks.top && settings.locks.bottom ? (height + 2 * tiltMargin) / fh : 0)
  function align(percent: number, extent: number, minLocked: boolean, maxLocked: boolean) {
    const edge = (1 - scale) * extent / 2 - bleed + tiltMargin
    let pos = percent * extent / 100
    if (minLocked) pos = Math.min(pos, -edge)
    if (maxLocked) pos = Math.max(pos, edge)
    return pos
  }
  return { scale, x: align(settings.anchorX, fw, settings.locks.left, settings.locks.right),
    y: align(settings.anchorY, fh, settings.locks.top, settings.locks.bottom) }
}
export function isWallpaperDepth(value: unknown): value is WallpaperDepth {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value) || Object.keys(value).some((k) => k !== 'settings' && k !== 'layers')) return false
  const depth = value as WallpaperDepth
  return (
    (depth.settings === undefined || isParallaxSettings(depth.settings)) &&
    (depth.layers === undefined ||
      (!!depth.layers &&
        typeof depth.layers === 'object' &&
        !Array.isArray(depth.layers) &&
        Object.entries(depth.layers).every(
          ([key, file]) => ['front', 'back', 'mask'].includes(key) && isMediaFilename(file)
        )))
  )
}

/** Inverse-project the viewport corners at the largest allowed tilt. The
 * farther edge can recede by at most sin(tilt) times the half-diagonal. */
export function parallaxBleed(width: number, height: number, settings: ParallaxSettings): number {
  const motion =
    (Math.max(Math.abs(settings.foreground), Math.abs(settings.background)) *
      Math.max(settings.horizontal, settings.vertical)) /
    100
  const angle = (settings.tilt * Math.PI) / 180
  const radius = Math.hypot(width, height) / 2
  return Math.ceil(
    (motion + radius * (1 - Math.cos(angle) + 2 * Math.sin(angle)) + 3 * settings.blur + 2) /
      Math.max(0.8, Math.cos(2 * angle))
  )
}
