import { useRef, useState, type PointerEvent as ReactPointer } from 'react'
import {
  themeAsset,
  themeParameterKey,
  type ThemePack,
  type ThemeParameter,
  type ThemeParamValue,
  type ThemeControlLayer
} from '@shared/themePack'
import Row, { RangeRow } from './KevinHudRow'
import Select from './Select'
import Switch from './Switch'
import ColorPicker from './ColorPicker'
import Collapse from './Collapse'
import type { AppEntry } from '@shared/types'
import {
  appWorkParamsFor,
  effectiveThemeParameterValue,
  parameterStorageScope,
  sortThemeParameterScopes,
  validThemeParameterValue
} from '@shared/themeParameters'

export type ParameterPatch = Record<string, ThemeParamValue | null>
export type ParameterLayer = 'app' | 'launcher'
interface Props {
  pack: ThemePack
  scope: string
  values: Record<string, ThemeParamValue>
  inherited?: Record<string, ThemeParamValue>
  onChange: (patch: ParameterPatch) => Promise<unknown>
  layer?: ParameterLayer
  /** An application-level group without an active app must not collect a hidden write. */
  hidden?: boolean
  /** Parameters owned by another control (for example the HUD skin dropdown). */
  exclude?: ReadonlySet<string>
}
export interface PackParameterOptions {
  layer?: ParameterLayer
  /** Launcher defaults (including the active app's native brand) used for inherited previews. */
  effective?: Record<string, ThemeParamValue>
}
/**
 * Split one declared scope into its launcher and application storage layers.
 * The layer defaults to `app` only when the scope itself is application-level,
 * so an old call site that passes `app` for a launcher parameter keeps writing
 * the launcher value exactly as before.
 */
export function packParameterProps(
  pack: ThemePack,
  scope: string,
  saved: Props['values'],
  onError: (error: unknown) => void,
  app?: Pick<AppEntry, 'id' | 'themeWorkParams'>,
  options: PackParameterOptions = {}
): Props {
  const declared = pack.parameters.filter(parameter => parameter.scope === scope)
  const layers = new Set(declared.map(parameterStorageScope))
  const layer: ParameterLayer =
    options.layer ?? (app && layers.size === 1 && layers.has('app') ? 'app' : 'launcher')
  const own = layer === 'app' ? app?.themeWorkParams : undefined
  const effective = options.effective ?? saved
  const inheritedBase = appWorkParamsFor(pack, effective, app?.themeWorkParams)
  const values: Props['values'] = {}
  const inherited: Props['values'] = {}
  for (const parameter of declared) {
    const key = themeParameterKey(pack.manifest.id, scope, parameter.id)
    if (parameterStorageScope(parameter) !== layer) {
      inherited[parameter.id] = effectiveThemeParameterValue(pack, parameter, inheritedBase)
      continue
    }
    const explicit = layer === 'app' ? own?.[key] : saved[key]
    // Only parameters without an explicit value at this layer inherit. A global
    // value is already shown by `values`, so reporting it as inherited would
    // offer a misleading reset back to itself. Parameters that do not have an
    // explicit value still receive the active theme family's effective default.
    if (validThemeParameterValue(parameter, explicit)) values[parameter.id] = explicit
    else inherited[parameter.id] = effectiveThemeParameterValue(pack, parameter, inheritedBase)
  }
  return {
    pack, scope, layer, hidden: layer === 'app' && !app,
    values,
    inherited: Object.keys(inherited).length ? inherited : undefined,
    onChange: patch => {
      const params = Object.fromEntries(Object.entries(patch).map(([id, value]) =>
        [themeParameterKey(pack.manifest.id, scope, id), value]))
      if (layer === 'launcher')
        return window.api.themeChoose({ params }).catch(onError)
      if (!app) return Promise.reject(new Error('请先在应用外观中编辑此参数'))
      return window.api.updateApp(app.id, { themeWorkParams: params }).catch(onError)
    }
  }
}
/**
 * Render every parameter of `pack` for one storage layer in the stable host
 * slot order. Reuses the same controls as the built-in appearance rows; it is
 * only a grouping helper, not a second settings implementation.
 */
export function PackParameterSections({
  pack,
  layer,
  saved,
  app,
  effective,
  excludeScopes,
  onError
}: {
  pack: ThemePack
  layer: ParameterLayer
  saved: Record<string, ThemeParamValue>
  app?: Pick<AppEntry, 'id' | 'themeWorkParams'>
  effective?: Record<string, ThemeParamValue>
  excludeScopes?: ReadonlySet<string>
  onError: (error: unknown) => void
}) {
  const scopes = sortThemeParameterScopes(new Set(pack.parameters
    .filter(parameter => parameterStorageScope(parameter) === layer &&
      !excludeScopes?.has(parameter.scope))
    .map(parameter => parameter.scope)))
  return <>{scopes.map(scope => {
    const props = packParameterProps(pack, scope, saved, onError, app, { layer, effective })
    return props.hidden ? null : <ThemeParameterSettings key={[app?.id, scope].join('/')} {...props}/>
  })}</>
}
export default function ThemeParameterSettings({ pack, scope, values, inherited, onChange, hidden, exclude, layer }: Props) {
  const declared = pack.parameters.filter((p) => p.scope === scope)
  const params = declared.filter((p) => !exclude?.has(p.id) && (!layer || parameterStorageScope(p) === layer))
  const [color, setColor] = useState(''),
    [draft, setDraft] = useState<Record<string, ThemeParamValue>>({})
  const gesture = useRef<{
    pointer: number
    handle: { x: string | number; y: string | number }
    patch: Record<string, number>
  } | null>(null)
  // The fallback also sees parameters owned by another control, so a
  // `visibleWhen` condition on an excluded selector still resolves its default.
  // Stored values that no longer fit the declared range/options fall back too.
  const value = (id: string) => {
    const parameter = declared.find((p) => p.id === id)
    if (!parameter) return undefined
    const saved = draft[id] ?? values[id]
    if (validThemeParameterValue(parameter, saved)) return saved
    return inherited?.[id] ?? parameter.default
  }
  const clamp = (p: ThemeParameter, v: number) =>
    Number(
      Math.min(
        p.max!,
        Math.max(p.min!, p.min! + Math.round((v - p.min!) / (p.step ?? 1)) * (p.step ?? 1))
      ).toFixed(8)
    )
  const dialGesture = useRef<{ pointer: number; value: number } | null>(null)
  if (hidden) return null
  function dial(p: ThemeParameter) {
    if (p.kind !== 'number' || p.control?.kind !== 'dial') return null
    const current = Number(value(p.id)),
      angle = ((-135 + (270 * (current - p.min!)) / (p.max! - p.min!)) * Math.PI) / 180
    function move(event: ReactPointer<SVGSVGElement>) {
      const active = dialGesture.current,
        matrix = event.currentTarget.getScreenCTM()
      if (!active || active.pointer !== event.pointerId || !matrix) return
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
      const fraction = Math.max(
        0,
        Math.min(1, ((Math.atan2(point.x - 32, 32 - point.y) * 180) / Math.PI + 135) / 270)
      )
      active.value = clamp(p, p.min! + fraction * (p.max! - p.min!))
      setDraft({ [p.id]: active.value })
    }
    return (
      <svg
        viewBox="0 0 64 64"
        className="theme-param-dial"
        role="slider"
        aria-label={p.name + '旋钮'}
        tabIndex={0}
        aria-valuemin={p.min}
        aria-valuemax={p.max}
        aria-valuenow={current}
        onPointerDown={(e) => {
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          dialGesture.current = { pointer: e.pointerId, value: current }
          move(e)
        }}
        onPointerMove={move}
        onPointerCancel={() => {
          dialGesture.current = null
          setDraft({})
        }}
        onPointerUp={(e) => {
          if (dialGesture.current?.pointer !== e.pointerId) return
          move(e)
          const next = dialGesture.current.value
          dialGesture.current = null
          setDraft({})
          void onChange({ [p.id]: next })
        }}
        onKeyDown={(e) => {
          const next =
            e.key === 'Home'
              ? p.min
              : e.key === 'End'
                ? p.max
                : ['ArrowRight', 'ArrowUp'].includes(e.key)
                  ? current + (p.step ?? 1)
                  : ['ArrowDown', 'ArrowLeft'].includes(e.key)
                    ? current - (p.step ?? 1)
                    : null
          if (next == null) return
          e.preventDefault()
          void onChange({ [p.id]: clamp(p, next) })
        }}
      >
        <circle cx="32" cy="32" r="25" fill="var(--field-bg)" stroke="var(--line)" />
        <line
          x1="32"
          y1="32"
          x2={32 + 20 * Math.sin(angle)}
          y2={32 - 20 * Math.cos(angle)}
          stroke="var(--brand)"
          strokeWidth="4"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  function surface(param: ThemeParameter) {
    const control = param.control
    if (control?.kind !== 'surface') return null
    const dimension = { x: control.width, y: control.height }
    const coord = (v: string | number | undefined, size: number) => {
      if (typeof v !== 'string') return v ?? 0
      const p = declared.find((item) => item.id === v)!
      return ((Number(value(v)) - p.min!) / (p.max! - p.min!)) * size
    }
    const paint = (v: string | undefined) => (typeof value(v ?? '') === 'string' ? String(value(v!)) : v)
    const layers = control.layers.map((layer: ThemeControlLayer, i) => {
      const x = coord(layer.x, control.width),
        y = coord(layer.y, control.height),
        w = coord(layer.width, control.width),
        h = coord(layer.height, control.height)
      const style = { fill: paint(layer.fill) ?? 'none', stroke: paint(layer.stroke) }
      switch (layer.shape) {
        case 'line':
          return (
            <line
              key={i}
              x1={x}
              y1={y}
              x2={coord(layer.x2, control.width)}
              y2={coord(layer.y2, control.height)}
              {...style}
            />
          )
        case 'rect':
          return <rect key={i} x={x} y={y} width={w} height={h} {...style} />
        case 'ellipse':
          return <ellipse key={i} cx={x} cy={y} rx={w / 2} ry={h / 2} {...style} />
        case 'path':
          return <path key={i} d={layer.d} {...style} />
        case 'image':
          return (
            layer.asset && (
              <image
                key={i}
                href={themeAsset(pack.manifest.id, layer.asset, pack.assetRevision)}
                x={x}
                y={y}
                width={w}
                height={h}
              />
            )
          )
      }
    })
    function move(event: ReactPointer<SVGSVGElement>) {
      const active = gesture.current
      const matrix = event.currentTarget.getScreenCTM()
      if (!active || active.pointer !== event.pointerId || !matrix) return
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
      for (const axis of ['x', 'y'] as const) {
        const id = active.handle[axis],
          size = dimension[axis]
        if (typeof id !== 'string') continue
        const p = params.find((v) => v.id === id)
        if (!p) continue
        active.patch[id] = clamp(p, p.min! + ((p.max! - p.min!) * point[axis]) / size)
      }
      setDraft({ ...active.patch })
    }
    return (
      <svg
        className="theme-param-surface"
        aria-label={param.name}
        viewBox={'0 0 ' + control.width + ' ' + control.height}
        onPointerMove={move}
        onPointerCancel={() => {
          gesture.current = null
          setDraft({})
        }}
        onPointerUp={(event) => {
          if (gesture.current?.pointer !== event.pointerId) return
          move(event)
          const patch = { ...gesture.current.patch }
          gesture.current = null
          setDraft({})
          void onChange(patch)
        }}
      >
        {layers}
        {control.handles.filter(h => params.some(p => p.id === h.x || p.id === h.y)).map((h) => (
          <circle
            key={h.id}
            tabIndex={0}
            role="button"
            aria-label={h.label}
            cx={coord(h.x, control.width)}
            cy={coord(h.y, control.height)}
            r={Math.max(4, Math.min(control.width, control.height) / 25)}
            className="theme-param-handle"
            onPointerDown={(event) => {
              event.preventDefault()
              const svg = event.currentTarget.ownerSVGElement!
              svg.setPointerCapture(event.pointerId)
              gesture.current = { pointer: event.pointerId, handle: h, patch: {} }
            }}
            onKeyDown={(event) => {
              const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight',
                vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown'
              if (!horizontal && !vertical) return
              const id = horizontal ? h.x : h.y
              if (typeof id !== 'string') return
              const p = params.find((v) => v.id === id)
              if (!p) return
              event.preventDefault()
              const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
              void onChange({ [id]: clamp(p, Number(value(id)) + (p.step ?? 1) * direction) })
            }}
          >
            <title>{h.label}</title>
          </circle>
        ))}
      </svg>
    )
  }
  const visible = params.filter(p => !p.visibleWhen || value(p.visibleWhen.parameter) === p.visibleWhen.equals)
  if (!visible.length) return null
  const surfaces = visible.filter(p => p.control?.kind === 'surface')
  const sharedSurface = surfaces.length === 1 ? surfaces[0] : undefined
  return (
    <div className="theme-parameters">
      <div className={'theme-param-panel' + (sharedSurface ? ' with-surface' : '')}>
        {sharedSurface && <div className="theme-param-preview">{surface(sharedSurface)}</div>}
        <div className="theme-param-list">
        {visible.map(p => {
          const reset = <button type="button" className="btn sm ghost theme-param-reset"
            aria-label={'重置' + p.name} title={inherited ? '恢复继承的' + p.name : '将' + p.name + '恢复默认值'}
            disabled={!Object.hasOwn(values, p.id)} onClick={() => void onChange({ [p.id]: null })}>
            <span aria-hidden="true">⟲</span>
          </button>
          return (
          <div
            key={p.id}
            className="theme-param"
            data-parameter-id={p.id}
            data-theme-pkg={pack.manifest.id}
            data-kl-css={p.control?.kind !== 'surface' ? p.control?.css : undefined}
          >
            {p.control && p.control.kind !== 'surface' && p.control.css && (
              <span className="kl-ornament" data-kl-ornament="" aria-hidden="true">
                <span className="surface" /><span className="rim" /><span className="facet" />
              </span>
            )}
            {p.control && p.control.kind !== 'surface' && p.control.svg && (
              <img
                alt=""
                className="theme-param-art mark"
                src={themeAsset(pack.manifest.id, p.control.svg, pack.assetRevision)}
              />
            )}
            {p.kind === 'number' ? (
              <RangeRow
                name={p.name}
                value={Number(value(p.id))}
                min={p.min!}
                max={p.max!}
                step={p.step ?? 1}
                onCommit={(v) => onChange({ [p.id]: v })}
                trailing={reset}
              />
            ) : p.kind === 'boolean' ? (
              <Row name={p.name}>
                <Switch
                  title={p.name}
                  checked={!!value(p.id)}
                  onChange={(v) => void onChange({ [p.id]: v })}
                />
                {reset}
              </Row>
            ) : p.kind === 'enum' ? (
              <Row name={p.name}>
                <Select
                  ariaLabel={p.name}
                  value={String(value(p.id))}
                  options={p.options!}
                  onChange={(v) => void onChange({ [p.id]: v })}
                />
                {reset}
              </Row>
            ) : (
              <Collapse
                open={color === p.id}
                header={
                  <Row name={p.name}>
                    <button
                      className="color-trigger"
                      aria-label={p.name}
                      aria-expanded={color === p.id}
                      onClick={() => setColor(color === p.id ? '' : p.id)}
                    >
                      <span className="color-trigger-fill" style={{ background: String(value(p.id)) }} />
                    </button>
                    {reset}
                  </Row>
                }
              >
                <div className="settings-color-panel">
                  <ColorPicker value={String(value(p.id))} onChange={(v) => void onChange({ [p.id]: v })} />
                </div>
              </Collapse>
            )}
            {dial(p)}
            {p !== sharedSurface && surface(p)}
          </div>
          )
        })}
        </div>
      </div>
    </div>
  )
}
