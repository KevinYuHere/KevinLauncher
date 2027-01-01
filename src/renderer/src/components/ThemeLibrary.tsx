import { useEffect, useRef, useState } from 'react'
import { isOfficialPack } from '@shared/officialExtensions'
import { themeAsset } from '@shared/themePack'
import { boundThemeValues } from '@shared/themeParameters'
import { useThemeLibrary } from '../theme/packRuntime'
import { visualBudget } from '../theme/shaderSurface'
import Collapse from './Collapse'
import Icon from './Icon'
import Row from './KevinHudRow'
import Switch from './Switch'
import { confirm } from './confirm'
import { showToast } from './toast'

export default function ThemeLibrary() {
  const library = useThemeLibrary()
  const [debug, setDebug] = useState(false)
  const [budget, setBudget] = useState({ ...visualBudget })
  const [pending, setPending] = useState(false)
  const busy = useRef(false)
  useEffect(() => {
    if (!debug) return
    const timer = setInterval(() => setBudget({ ...visualBudget }), 600)
    return () => clearInterval(timer)
  }, [debug])
  async function command(action: () => Promise<unknown>) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    try { await action() }
    catch (error) { showToast(String(error)) }
    finally { busy.current = false; setPending(false) }
  }
  const uninstall = (id: string, name: string) => command(async () => {
    if (await confirm('卸载扩展包「' + name + '」？重新安装后可以继续使用已保存的设置。')) {
      await window.api.themeUninstall(id)
    }
  })
  if (!library) return <p role="status">正在读取扩展包…</p>
  const { packs, choice } = library
  return (
    <section className="extension-library" aria-label="扩展管理" data-appearance-target="manager.extensionLibrary"
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={event => {
        event.preventDefault()
        const file = event.dataTransfer.files[0]
        if (file) void command(() => window.api.themeInstall(file))
      }}>
      <div className="settings"><Row name="添加扩展包" desc="选择 .kltheme 文件，也可以把文件拖到这里。">
        <button className="btn sm" disabled={pending} onClick={() => void command(() => window.api.themeInstall())}>导入扩展包</button>
      </Row></div>
      {library.safe && <p role="status">本次使用安全模式。可以停用或卸载最近添加的扩展包，然后重新打开启动器。</p>}
      {library.quarantined?.map(id => <div className="settings" data-extension-id={id} key={id}><Row name={id} desc="已隔离">
        <Switch title={'启用' + id} label={choice.disabled.includes(id) ? '已停用' : '已启用'}
          checked={!choice.disabled.includes(id)} disabled={pending}
          onChange={on => void command(() => window.api.themeChoose({ enable: { id, enabled: on } }))} />
        <button className="btn sm ghost" disabled={pending} onClick={() => void uninstall(id, id)}>卸载</button>
      </Row></div>)}
      {packs.length > 0 && <div className="theme-pack-grid">
        {packs.map(pack => {
          const { id, name, author, version, description } = pack.manifest
          const selectedCover=boundThemeValues(pack,'theme','palette',choice.params).preview
          const preview=typeof selectedCover==='string' ? selectedCover : pack.manifest.preview
          const enabled = !choice.disabled.includes(id)
          const official = isOfficialPack(pack)
          const cover = preview && themeAsset(id, preview, pack.assetRevision)
          return <article className="settings" key={id} data-extension-id={id} data-disabled={!enabled || undefined} aria-label={name}>
            <div className="extension-cover" aria-hidden="true">
              {cover && <img key={cover} alt="" loading="lazy" src={cover} onError={e => { e.currentTarget.hidden = true }}/>}
              <Icon name="modules" size={36}/>
            </div>
            <div className="extension-heading">
              <h4>{name}</h4>
              <small>{official ? '官方扩展' : author} · {version}</small>
            </div>
            {description && <p>{description}</p>}
            <div className="media-row">
              <Switch title={'启用' + name} label={enabled ? '已启用' : '已停用'} checked={enabled} disabled={pending}
                onChange={on => void command(() => window.api.themeChoose({ enable: { id, enabled: on } }))} />
              <button className="btn sm ghost" disabled={pending} onClick={() => void command(() => window.api.themeExport(id))}>导出</button>
              {!official && <button className="btn sm ghost" disabled={pending} onClick={() => void uninstall(id, name)}>卸载</button>}
            </div>
          </article>
        })}
      </div>}
      <div className="settings">
        <Row name="扩展开发" desc="在自己的编辑器修改文件，在启动器里查看效果。">
          <div className="media-row">
            <button className="btn sm ghost" disabled={pending} onClick={() => void command(() => window.api.themeSdk())}>保存创作手册与模板</button>
            <button className="btn sm ghost" disabled={pending} onClick={() => void command(() => window.api.themeDevelop())}>预览本地开发目录</button>
          </div>
        </Row>
        <Collapse open={debug} header={<Row name="校验与性能"><button className="btn sm ghost" aria-expanded={debug}
          onClick={() => setDebug(!debug)}>{debug ? '收起' : '查看'}</button></Row>}>
          {debug && <div className="settings-section" role="status">
            <p>渲染 {budget.frameMs.toFixed(1)} ms · 粒子 {budget.particles} · 着色器 {budget.shaders} · 纹理约 {(budget.textureBytes / 1048576).toFixed(1)} MiB · {budget.paused ? '已休眠' : '运行中'}</p>
            {[...library.warnings, ...packs.flatMap(p => p.warnings), ...budget.errors].map((msg,i) => <p key={i}>{msg}</p>)}
          </div>}
        </Collapse>
      </div>
    </section>
  )
}
