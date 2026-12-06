import { useEffect, useRef, useState } from 'react'
import { SPECIAL_AREAS, SPECIAL_AREA_GROUPS, uniformTheme, type ThemeAssignments, type SpecialAreaDefinition } from '@shared/specialTheme'
import { resolveThemeSlot } from '@shared/themeChoice'
import { availableSelection, classicCatalog } from '@shared/classicAppearance'
import { offersThemeWork } from '@shared/themePack'
import { parameterStorageScope } from '@shared/themeParameters'
import { previewThemeEffect, useThemeLibrary } from '../theme/packRuntime'
import { showToast } from './toast'
import Select from './Select'
import Row from './KevinHudRow'
import Collapse from './Collapse'
import ThemeParameterSettings, { packParameterProps } from './ThemeParameterSettings'

export default function AppearanceMixSettings({ legacyAreas }: { legacyAreas: ThemeAssignments }) {
  const state = useThemeLibrary()
  const [regions, setRegions] = useState(false)
  const [preview, setPreview] = useState<{ id: string; stamp: number } | null>(null)
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!preview || !state || !host.current) return
    host.current.scrollIntoView({block: 'center', behavior: 'instant'})
    return previewThemeEffect('pageTransition', host.current, preview.id, state)
  }, [preview, state])
  if (!state) return null

  const { choice } = state
  const available = (id: string) => availableSelection(id, state)
  const packs = state.packs.filter(p => available(p.manifest.id))
  const native = classicCatalog(state)?.themes ?? []
  const options = [
    { value: 'default', label: '启动器默认' },
    ...native.map(t => ({value: t.id, label: t.label})),
    ...packs.filter(p => offersThemeWork(p, 'theme')).map(p => ({value: p.manifest.id, label: p.manifest.name}))
  ]
  const onError = (error: unknown) => showToast(String(error))
  // The page-transition sweep is owned by the `pageTransition` slot, which may
  // be a different package from the area theme. Its launcher-scoped direction
  // parameter must be edited on that owner, exactly where the sweep previews.
  const transitionOverridden = !!choice.scopes.transition?.pageTransition ||
    !!choice.scopes.transition?.theme || !!choice.areas.transition
  function row(area?: SpecialAreaDefinition) {
    const original = area && !choice.global ? legacyAreas[area.id] : undefined
    const selected = area ? choice.scopes[area.id]?.theme ?? choice.areas[area.id] ?? original ?? ''
      : choice.global ?? uniformTheme(legacyAreas)
    const targets = area ? [area.id] : []
    const resolved = resolveThemeSlot(choice, targets, 'theme', available) ?? original
    const pack = packs.find(p => p.manifest.id === resolved)
    const scopes = area ? ['target.' + area.id] : [
      'theme', ...Object.keys(pack?.materials ?? {}).map(name => 'material.' + name),
      ...(pack?.ambienceId ? ['ambience.' + pack.ambienceId] : [])
    ]
    const page = area?.id === 'transition'
      ? resolveThemeSlot(choice, targets, 'pageTransition', available) ?? original
      : !area ? resolveThemeSlot(choice, [], 'pageTransition', available) : null
    const pagePack = page ? packs.find(p => p.manifest.id === page) : undefined
    const canPreview = page && !state?.safe &&
      (native.some(n => n.id === page) || packs.some(p => p.manifest.id === page && p.pageTransition))
    // Exactly one visible editor: the global row owns the inherited sweep,
    // while an explicit transition-area selection moves the same parameter to
    // that row. Other areas never repeat the page parameter.
    const pageParameterHost = !area || area.id === 'transition'
    const showPageParameters = pageParameterHost && !!pagePack &&
      (area ? transitionOverridden : !transitionOverridden) &&
      pagePack.parameters.some(parameter =>
        parameter.scope === 'transition.page' && parameterStorageScope(parameter) === 'launcher')
    const title = area?.label ?? '整体主题'
    return <div key={area?.id ?? 'theme'} data-mix-region={area?.id}>
      <Row name={title} desc={area?.hint}>
        <div className="media-row">
          <Select ariaLabel={area ? '区域 · ' + title : title} value={selected}
            options={area ? [{value:'', label:'跟随整体设置'}, ...options] : options} placeholder="已选作品暂不可用"
            onChange={value => {
              setPreview(null)
              void window.api.themeChoose(area
                ? {areas: {[area.id]: value || null}, scopes: {[area.id]: {theme: null}}}
                : {global: value}).catch(onError)
            }}/>
          {area?.id === 'transition' && <button type="button" className="btn sm ghost" aria-label="预览切页转场"
            disabled={!canPreview} onClick={() => {
              if (page && !matchMedia('(prefers-reduced-motion: reduce)').matches)
                setPreview({id: page, stamp: performance.now()})
            }}>预览</button>}
        </div>
      </Row>
      {area?.id === 'transition' && preview && <div className="appearance-effect-preview" key={preview.stamp}
        ref={host} aria-label="切页转场预览画布"><span>切页转场</span></div>}
      {pack && scopes.filter(scope => pack.parameters.some(p =>
        p.scope === scope && parameterStorageScope(p) === 'launcher')).map(scope =>
        <ThemeParameterSettings key={pack.manifest.id + '/' + scope} {...packParameterProps(pack, scope, choice.params, onError, undefined, {layer:'launcher'})}/>)}
      {showPageParameters && <ThemeParameterSettings key={pagePack!.manifest.id + '/transition.page'}
        {...packParameterProps(pagePack!, 'transition.page', choice.params, onError, undefined, {layer:'launcher'})}/>}
    </div>
  }
  return <div className="appearance-mix">
    {row()}
    <Collapse open={regions} header={<Row name="区域混搭" desc={SPECIAL_AREAS.length + ' 个界面区域可单独选择主题'}>
      <button className="btn sm ghost" aria-expanded={regions} onClick={() => {setPreview(null); setRegions(!regions)}}>{regions ? '收起' : '选择区域主题'}</button>
    </Row>}>
      {regions && SPECIAL_AREA_GROUPS.map(group => <div className="theme-group" key={group}>
        <div className="settings-group-title">{group}</div>
        {SPECIAL_AREAS.filter(a => a.group === group).map(area => row(area))}
      </div>)}
    </Collapse>
  </div>
}
