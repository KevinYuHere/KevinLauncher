import Row, { RangeRow } from './KevinHudRow'
import Checkbox from './Checkbox'
import { useState, type ReactElement } from 'react'
import type { AppEntry, Wallpaper } from '@shared/types'
import { isVideoFile } from '@shared/appEntry'
import { wallpaperParallax, PARALLAX_RANGES, type ParallaxSettings } from '@shared/parallax'
import Select from './Select'
import Switch from './Switch'
import { showToast } from './toast'
import CutoutWorkbench from './CutoutWorkbench'

const numbers: Record<keyof typeof PARALLAX_RANGES, string> = {
  foreground: '前景位移（像素）',
  background: '背景位移（像素）',
  horizontal: '水平幅度（%）',
  vertical: '垂直幅度（%）',
  tilt: '倾斜角度',
  blur: '背景虚化',
  stiffness: '跟随速度',
  damping: '阻尼',
  scale: '前景缩放',
  anchorX: '前景水平位置',
  anchorY: '前景垂直位置'
}
export default function ParallaxSettingsPanel({
  entry,
  wallpaper,
  onClose
}: {
  entry: AppEntry
  wallpaper?: Wallpaper
  onClose: () => void
}): ReactElement {
  const [config, setConfig] = useState<ParallaxSettings>(() =>
    structuredClone(wallpaperParallax(wallpaper?.file, wallpaper?.depth?.settings ?? entry.wallpaperSettings?.parallax))
  )
  const [busy, setBusy] = useState(false)
  const [workbench, setWorkbench] = useState(false)
  const [bottomOverride, setBottomOverride] = useState<boolean>()
  const video = isVideoFile(wallpaper?.file)
  const change = (patch: Partial<ParallaxSettings>) => setConfig((previous) => ({ ...previous, ...patch }))
  async function save(reset = false) {
    setBusy(true)
    try {
      await window.api.setWallpaperDepth(entry.id, wallpaper?.id ?? null, reset ? null : config)
      onClose()
    } catch (error) {
      showToast(String(error))
    } finally {
      setBusy(false)
    }
  }
  const dual = !video && (config.mode === 'smart' || config.mode === 'pair')
  return (
    <section className="depth-settings" aria-label="2.5D 视差设置">
      <h3>{wallpaper?.name ?? '此应用的默认视差'}</h3>
      <Row name="显示方式" desc={video ? '视频可以整幅随鼠标轻轻移动。关闭景深后，视频仍会照常播放。' : undefined}>
        <Select
          ariaLabel="显示方式"
          value={config.mode}
          options={[
            { value: 'off', label: video ? '关闭景深' : '静止壁纸' },
            { value: 'single', label: video ? '单层景深' : '单层轻视差' },
            ...(video
              ? []
              : [
                  { value: 'smart', label: '智能抠图双层' },
                  { value: 'pair', label: '手动搭配双层' }
                ])
          ]}
          onChange={(value) => change({ mode: value as ParallaxSettings['mode'] })}
        />
      </Row>
      {dual && wallpaper && config.mode === 'pair' && (
        <div className="media-row">
          {(['front', 'back'] as const).map((key) => (
            <button
              type="button"
              className="btn sm"
              key={key}
              onClick={() =>
                void window.api
                  .pickWallpaperLayer(entry.id, wallpaper.id, key)
                  .catch((error) => showToast(String(error)))
              }
            >
              {wallpaper.depth?.layers?.[key] ? '更换' : '选择'}
              {key === 'front' ? '透明前景' : '背景图'}
            </button>
          ))}
        </div>
      )}
      {dual && wallpaper && config.mode === 'smart' && (
        <button type="button" className="btn sm" onClick={() => setWorkbench(true)}>
          打开抠图工作台
        </button>
      )}
      {workbench && wallpaper && (
        <CutoutWorkbench
          entry={entry}
          wallpaper={wallpaper}
          settings={config}
          bottomOverride={bottomOverride}
          onSaved={(value) => {
            setConfig(value)
            setBottomOverride(value.locks.bottom)
            setWorkbench(false)
          }}
          onClose={() => setWorkbench(false)}
        />
      )}
      {config.mode !== 'off' && (
        <>
          <Row name="跟随手感">
            <Select
              ariaLabel="跟随手感"
              value={`${config.stiffness}/${config.damping}`}
              options={[
                { value: '115/21', label: '柔和漂浮' },
                { value: '260/30', label: '丝滑跟手' },
                { value: '65/24', label: '沉稳阻尼' },
                ...(['115/21', '260/30', '65/24'].includes(`${config.stiffness}/${config.damping}`)
                  ? []
                  : [{ value: `${config.stiffness}/${config.damping}`, label: '自定义' }])
              ]}
              onChange={(value) => {
                const [stiffness, damping] = value.split('/').map(Number)
                change({ stiffness, damping })
              }}
            />
          </Row>
          {(Object.keys(numbers) as (keyof typeof numbers)[])
            .filter((key) => dual || !['foreground', 'blur', 'scale', 'anchorX', 'anchorY'].includes(key))
            .map((key) => (
              <RangeRow
                key={key}
                name={numbers[key]}
                min={PARALLAX_RANGES[key][0]}
                max={PARALLAX_RANGES[key][1]}
                step={key === 'scale' ? 0.01 : 1}
                value={config[key]}
                onChange={(value) => change({ [key]: value })}
              />
            ))}
          {(
            [
              ['reverse', '鼠标反向移动'],
              ['returnToCenter', '鼠标离开后回正'],
              ['breathe', '静止时轻轻呼吸'],
              ...(dual ? [['shadow', '前景微投影']] : [])
            ] as [keyof Pick<ParallaxSettings, 'reverse' | 'returnToCenter' | 'breathe' | 'shadow'>, string][]
          ).map(([key, title]) => (
            <Row key={key} name={title}>
              <Switch title={title} checked={config[key]} onChange={(v) => change({ [key]: v })} />
            </Row>
          ))}
          {config.breathe && (
            <RangeRow
              name="呼吸幅度"
              min={0}
              max={20}
              value={config.breatheAmount ?? 8}
              display={(v) => v + '%'}
              onChange={(v) => change({ breatheAmount: v })}
            />
          )}
          {dual && (
            <>
              <Row name="自动主题取色">
                <Select
                  ariaLabel="自动主题取色"
                  value={config.accent}
                  options={[
                    { value: 'original', label: '整张壁纸' },
                    { value: 'foreground', label: '前景角色' }
                  ]}
                  onChange={(value) => change({ accent: value as ParallaxSettings['accent'] })}
                />
              </Row>
              <Row name="贴边保护">
                <div className="media-row">
                  {(['top', 'bottom', 'left', 'right'] as const).map((key, i) => (
                    <Checkbox
                      key={key}
                      label={['上', '下', '左', '右'][i]}
                      checked={config.locks[key]}
                      onChange={(value) => {
                        if (key === 'bottom') setBottomOverride(value)
                        change({ locks: { ...config.locks, [key]: value } })
                      }}
                    />
                  ))}
                </div>
              </Row>
            </>
          )}
        </>
      )}
      <div className="media-row">
        <button className="btn sm primary" disabled={busy} onClick={() => void save()}>
          保存视差
        </button>
        {wallpaper && (
          <button className="btn sm ghost" disabled={busy} onClick={() => void save(true)}>
            跟随应用默认
          </button>
        )}
        <button className="btn sm ghost" onClick={onClose}>
          关闭
        </button>
      </div>
    </section>
  )
}
