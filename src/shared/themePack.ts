import type { ThemeModule, ThemeModulePage, ThemeModulePatch } from './themeModules'
/** First payload with explicit per-surface motion and HUD phase artwork. */
export const THEME_VISUAL_PROTOCOL_VERSION = '3.1.4-beta.2'

export type ThemeCapability = 'materials' | 'areas' | 'ambience' | 'effects' | 'transitions' | 'hud' | 'parameters' | 'modules' | 'pages' | 'patches' | 'gameProfiles'
export type ThemeParamValue = number | string | boolean
export type ThemeParameterScope = 'theme' | 'hud' | `material.${string}` | `module.${string}` | `ambience.${string}` | `target.${string}` | 'effect.click' | 'effect.hold' | 'transition.page' | 'transition.launch'
/** Persistence and settings-page layer, independent of the visual scope above. */
export type ThemeParameterStorageScope = 'app' | 'launcher'
export type ThemeBindingTarget = 'uniform' | 'material' | 'area' | 'ambience' | 'effect' | 'hud' | 'module' | 'palette' | 'transition'
export interface ThemeControlLayer {
  shape: 'rect' | 'ellipse' | 'line' | 'path' | 'image'
  x?: number | string
  y?: number | string
  x2?: number | string
  y2?: number | string
  width?: number | string
  height?: number | string
  d?: string
  asset?: string
  fill?: string
  stroke?: string
}
export interface ThemeControlHandle { id: string; label: string; x: number | string; y: number | string }
export type ThemeParameterControl =
  | { kind: 'slider' | 'dial' | 'swatch' | 'switch' | 'select'; css?: string; svg?: string }
  | { kind: 'surface'; width: number; height: number; layers: ThemeControlLayer[]; handles: ThemeControlHandle[] }
export interface ThemeParameter {
  scope: ThemeParameterScope
  id: string
  name: string
  kind: 'number' | 'color' | 'boolean' | 'enum'
  default: ThemeParamValue
  /**
   * Where the host persists and edits this parameter. Missing keeps the
   * historical package contract: launch and HUD parameters belong to an app,
   * every other scope belongs to the launcher.
   */
  storageScope?: ThemeParameterStorageScope
  /** Use an explicitly chosen value first, then the package's current complete design. */
  inherit?: { parameter: string; values?: Record<string, ThemeParamValue> }
  min?: number
  max?: number
  step?: number
  options?: { value: string; label: string }[]
  bindings: { to: ThemeBindingTarget; property: string; values?: Record<string, string | null> }[]
  visibleWhen?: { parameter: string; equals: ThemeParamValue }
  control?: ThemeParameterControl
}
export function themeParameterKey(packId: string, scope: string, id: string) {
  return [packId, scope, id].join('/')
}
export const DEFAULT_HUD_SKIN_ID = 'official.default-hud'
export interface ThemeTextureLayer {
  texture:string
  placement:'tile'|'corners'|'cover'
  opacity:number
  scale:number
  rotate:boolean
}
export interface ThemeMaterial {
  finish?: 'matte' | 'scan' | 'lightguide'
  layers?:ThemeTextureLayer[]
  name: string
  blur: number
  saturation: number
  brightness: number
  grain: number
  texture?: string
  normal?: string
  shader?: string
}
export const AREA_PRESENTATION = {
  opticalStyle: ['filament','spectrum','prism'],
  textStyle: ['sans', 'serif', 'compact'],
  numberStyle: ['mono', 'narrow', 'dial'],
  iconStyle: ['wire', 'solid', 'double'],
  entryMotion: ['rise','trace','slide'],
  treatment: ['badge','rail','diamond','thin','double','markers','round','square','stepped','frame','corners','underline','lit','inset','bevel']
} as const
export type AreaPresentation = { [K in keyof typeof AREA_PRESENTATION]?: typeof AREA_PRESENTATION[K][number] }
export interface ThemeAreaRecipe extends AreaPresentation {
  hoverMotion?: 'rain'
  toggleMotion?: 'rain-sweep' | 'none'
  ornament?: 'hidden'
  inheritArtwork?: boolean
  shape?: 'crystal' | 'native'
  material?:string
  rim?:number
  shimmer?:boolean
  ripple?:boolean
  color?: string
  cut?: number
  radius?: number
  css?: string
  svg?: string
  shader?: string
}
export type StandardHudControl = 'background' | 'border' | 'radius'
/** Polygon in local 0..1 UVs (top-left origin), with a screen-space offset in DIP. */
export interface RefractionFacet { points: [number, number][]; offset: [number, number] }
export interface HudPhaseArtwork {
  css?: string
  svg?: string
  decoration?: 'rain' | 'edge-glow' | 'none'
}
export type HudArtworkPhases = Partial<Record<'announce' | 'monitor', HudPhaseArtwork>>
export interface ThemeHudRecipe extends ThemeAreaRecipe {
  phases?: HudArtworkPhases
  decoration?: 'rain' | 'edge-glow'
  visibilityMotion?: 'rain-sweep'
  handoverMotion?: 'wipe' | 'fade' | 'none'
  cornerStyle?: 'square'
  facets?: RefractionFacet[]
  standardControls?: StandardHudControl[]
  /** Direction of a horizontal HUD decoration (for example code rain). */
  direction?: 'left' | 'right'
  /** One selected edge for an edge-light HUD decoration. */
  edge?: 'top' | 'right' | 'bottom' | 'left'
  /**
   * Host-painted decoration that reuses the scene signal field. `rain` keeps
   * the HUD's declared `direction` and never scales the shared CSS font size.
   */
  glyphFlow?: 'rain'
}
export interface ThemeAmbience {
  /** Optional public name for the launcher scene-atmosphere picker. */
  name?: string
  signalField?: 'filament'|'spectrum'|'prism'
  spotlight?: boolean
  color?:string
  digitalRows?:number
  field?:'drops'|'dots'|'scanlines'
  depth?:number[]
  gravity?:number
  rotation?:number
  twinkle?:number
  swirl?:number
  attachment?:'snow'|'petals'|'drops'
  kind: 'snow' | 'petals' | 'rain' | 'fireflies' | 'stars' | 'leaves' | 'digital'
  density: number
  wind: number
  mouse: boolean
  accumulation: 'dynamic' | 'static' | 'off'
  thickness: number
  seconds: number
  sprite?: string
}
export const GLYPH_LAYOUTS = ['converge', 'duplex', 'branch', 'orbit', 'rails', 'stack', 'rain'] as const
export const GLYPH_RELEASES = ['collapse', 'echo', 'scatter', 'rain'] as const
export interface ThemeEffect {
  glyphPaint?: 'wire'|'filament'|'spectrum'|'prism'|'rain'
  alphabet?: string
  glyphLayout?: typeof GLYPH_LAYOUTS[number]
  releaseLayout?: typeof GLYPH_RELEASES[number]
  glyphLength?: number
  glyphStepMs?: number
  tintSvg?: boolean
  sweepMs?:number
  kind: 'frost' | 'spark' | 'ring' | 'glyphs'
  color: string
  count: number
  trail: boolean
  svg?: string
}
export interface ThemeManifest {
  /** Selected visual effects may take their accent from the active application. */
  accentSource?: 'app'
  schemaVersion: 2
  minLauncherVersion: string
  id: string
  version: string
  name: string
  author: string
  license: string
  description?: string
  preview?: string
  capabilities: ThemeCapability[]
  hostModule?: 'kevinHud'
  works?: ThemeWorkSlot[]
}
export interface ThemePack {
  gameProfiles?: Record<string, import('./extensionGames').ExtensionGameProfile>
  classics?: import('./classicAppearance').ClassicCatalog
  /** Assigned only when the main process loads a matching application-bundled archive. */
  source?: 'bundled'
  assetRevision?:string
  design?:{shadow?:string;easing?:string;font?:string}
  manifest: ThemeManifest
  light: Record<string, string>
  dark: Record<string, string>
  materials: Record<string, ThemeMaterial>
  areas: Record<string, ThemeAreaRecipe>
  parameters: ThemeParameter[]
  modules: Record<string, ThemeModule>
  pages: Record<string, ThemeModulePage>
  patches: Record<string, ThemeModulePatch>
  ambienceId?: string
  ambience?: ThemeAmbience
  click?: ThemeEffect
  hold?: ThemeEffect
  pageTransition?: ThemeTransition
  launchTransition?: ThemeTransition
  hud?: ThemeHudRecipe
  css: Record<string, string>
  svg: Record<string, string>
  shaders: Record<string, string>
  assetNames: string[]
  warnings: string[]
}
/** Packages with launcher artwork can be selected as a visual theme. */
export function hasLauncherAppearance(pack: ThemePack): boolean {
  if (pack.classics) return false
  if (pack.manifest.works) return pack.manifest.works.includes('theme')
  return (pack.manifest.capabilities ?? []).some(capability =>
    ['areas', 'materials', 'ambience', 'effects', 'transitions'].includes(capability)
  ) || Object.keys(pack.light).length > 0 || Object.keys(pack.dark).length > 0 || Object.values(pack.design ?? {}).some(Boolean)
}
/**
 * Launch transitions can either be a packaged fragment overlay (the classic
 * `shader` path) or a host-provided runtime. `freeze-shatter` is the generic
 * runtime that freezes the current window image and breaks it from a measured
 * source point; a package may still supply the frost overlay shader.
 */
export const SCREEN_PASS_MS = { siphon: 1050, sobel: 950, prism: 1100, rain: 1150 } as const
export type ScreenPass = keyof typeof SCREEN_PASS_MS
export function isScreenPass(value: unknown): value is ScreenPass {
  return typeof value === 'string' && Object.hasOwn(SCREEN_PASS_MS, value)
}
export type ThemeLaunchRuntime = 'freeze-shatter' | 'screen-pass' | 'rain-sweep'
/**
 * Host-painted travelling rain band axis. Page transitions default to `right`
 * and launch transitions to `down`; all four axes share one painter and one
 * parameter contract so third-party packages never grow a second sweep.
 */
export const THEME_SWEEP_DIRECTIONS = ['left', 'right', 'up', 'down'] as const
export type ThemeSweepDirection = (typeof THEME_SWEEP_DIRECTIONS)[number]
export function isThemeSweepDirection(value: unknown): value is ThemeSweepDirection {
  return typeof value === 'string' &&
    (THEME_SWEEP_DIRECTIONS as readonly string[]).includes(value)
}
export interface ThemeTransition {
  shader?: string
  sweepMs: number
  runtime?: ThemeLaunchRuntime
  screenPass?: ScreenPass
  /** Direction of the host-painted rain sweep runtime. */
  direction?: ThemeSweepDirection
  /** Freeze phase in ms (runtime only). */
  freezeMs?: number
  /** Shatter phase in ms (runtime only). */
  shatterMs?: number
  /** Fracture cell budget (runtime only). */
  shards?: number
  /** Deep ice tint used by the runtime's frozen plate (runtime only). */
  tint?: string
}
export interface ThemeScopeChoice {
  theme?: string
  materials?: string
  ambience?: string
  click?: string
  hold?: string
  pageTransition?: string
  launchTransition?: string
}
export type ThemeSlot = keyof ThemeScopeChoice
export type ThemeWorkSlot = Exclude<ThemeSlot, 'hold'>
export function offersThemeWork(pack: ThemePack, slot: ThemeWorkSlot): boolean {
  if (pack.classics || (pack.manifest.works && !pack.manifest.works.includes(slot))) return false
  if (slot === 'theme') return hasLauncherAppearance(pack)
  if (slot === 'materials') return Object.keys(pack.materials).length > 0
  if (slot === 'click') return !!(pack.click || pack.hold)
  return !!pack[slot]
}
export interface ThemeChoice {
  independentEffects?: boolean
  global: string | null
  areas: Record<string, string>
  scopes: Record<string, ThemeScopeChoice>
  materials: string | null
  ambience: string | null
  click: string | null
  hold: string | null
  pageTransition: string | null
  launchTransition: string | null
  disabled: string[]
  params: Record<string, ThemeParamValue>
  snow?: Partial<ThemeAmbience>
}
export type ThemeChoiceEdit = Partial<Pick<ThemeChoice, 'global' | 'disabled' | 'snow'>> & {
  /** Applies the same work to pointer press, hold and release throughout the launcher. */
  click?: string
  areas?: Record<string, string | null> | null
  scopes?: Record<string, Partial<Record<ThemeSlot, string | null>> | null> | null
  params?: Record<string, ThemeParamValue | null>
  enable?: { id: string; enabled: boolean }
}
export const EMPTY_THEME_CHOICE: ThemeChoice = {
  independentEffects: true,
  global: null, areas: {}, scopes: {}, materials: null, ambience: null, click: null, hold: null,
  pageTransition: null, launchTransition: null, disabled: [], params: {}
}
export interface ThemeRegistrySnapshot {
  choice: ThemeChoice
  packs: ThemePack[]
  safe: boolean
  quarantined?: string[]
  warnings: string[]
}
export interface ThemePlatformApi {
  themeRegistry(): Promise<ThemeRegistrySnapshot>
  themeChoose(choice: ThemeChoiceEdit): Promise<ThemeRegistrySnapshot>
  themeInstall(file?: File): Promise<ThemeRegistrySnapshot | null>
  themeDevelop(): Promise<ThemeRegistrySnapshot | null>
  themeUninstall(id: string): Promise<ThemeRegistrySnapshot>
  themeSdk(): Promise<boolean>
  themeExport(id: string): Promise<boolean>
  onThemesChanged(listener: () => void): () => void
}
export const DEFAULT_AMBIENCE: ThemeAmbience = {
  kind: 'snow',
  density: 70,
  wind: 0.4,
  mouse: true,
  accumulation: 'dynamic',
  thickness: 6,
  seconds: 30
}
export function themeAsset(id: string, name: string, revision?:string) {
  return (
    'kevin-media://theme-asset/' +
    encodeURIComponent(id) +
    '/' +
    name.split('/').map(encodeURIComponent).join('/')+(revision?'?rev='+encodeURIComponent(revision):'')
  )
}
