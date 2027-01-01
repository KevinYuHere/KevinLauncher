import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { isVideoFile } from '@shared/appEntry'
import { fileUrl, viewerPath } from './media'
import Icon from './components/Icon'
import { FIT_VIEW, fitScale, visibleView, zoomAt, zoomLabel, zoomLimits, type Size } from './gallery/viewport'

interface ViewerProps {
  path: string
}

const STEP = 1.25

export default function Viewer({ path }: ViewerProps): ReactElement {
  const [shown, setShown] = useState(path)
  const name = shown.split(/[\\/]/).pop() ?? shown
  const isVideo = isVideoFile(name)
  const stageRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const generation = useRef(0)
  const [natural, setNatural] = useState<Size | null>(null)
  const [stage, setStage] = useState<Size>({ w: 0, h: 0 })
  const [view, setView] = useState(FIT_VIEW)
  const [failed, setFailed] = useState(false)
  const [dragging, setDragging] = useState(false)

  const ready = !!natural && !!stage.w && !!stage.h
  const canZoom = ready && !isVideo
  const fit = canZoom ? fitScale(natural, stage) : 1
  const scale = fit * view.zoom
  const { min, max } = zoomLimits(fit)

  const endDrag = useCallback(() => {
    drag.current = null
    setDragging(false)
  }, [])
  const reset = useCallback(() => {
    endDrag()
    setView(FIT_VIEW)
  }, [endDrag])

  // The main process reuses the window. Updating only the hash may leave the
  // original document alive, even if the new gallery has a different path.
  useEffect(() => {
    const reopen = (): void => {
      const target = viewerPath(location.hash)
      if (!target) return
      generation.current++
      setShown(target)
    }
    window.addEventListener('hashchange', reopen)
    return () => window.removeEventListener('hashchange', reopen)
  }, [])
  useLayoutEffect(() => {
    setNatural(null)
    setFailed(false)
    reset()
  }, [shown, reset])

  const navigate = useCallback((delta: number) => {
    const current = ++generation.current
    void window.api.galleryViewerNav(delta).then((next) => {
      if (next && current === generation.current) setShown(next)
    })
  }, [])

  const [controls, setControls] = useState(true)
  useEffect(() => {
    let timer = 0
    const poke = (): void => {
      setControls(true)
      clearTimeout(timer)
      timer = window.setTimeout(() => setControls(false), 1000)
    }
    poke()
    window.addEventListener('mousemove', poke)
    return () => {
      window.removeEventListener('mousemove', poke)
      clearTimeout(timer)
    }
  }, [shown])

  useLayoutEffect(() => {
    const el = stageRef.current!
    const measure = (): void => setStage({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (canZoom) setView(current => visibleView(current, natural, stage))
  }, [canZoom, natural, stage])

  const adjust = useCallback((factor: number | 'original', x = 0, y = 0): void => {
    if (!canZoom) return
    setView(current => {
      const next = factor === 'original' ? 1 / fit : current.zoom * factor
      return visibleView(zoomAt(current, next, fit, x, y), natural, stage)
    })
  }, [canZoom, fit, natural, stage])

  useEffect(() => {
    if (!canZoom) return
    const el = stageRef.current!
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const r = el.getBoundingClientRect()
      adjust(Math.exp(-event.deltaY * .0015), event.clientX - r.left - r.width / 2,
        event.clientY - r.top - r.height / 2)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [adjust, canZoom])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === 'Escape') void window.api.windowClose()
      else if (e.target instanceof HTMLVideoElement) return
      else if (e.key === 'ArrowLeft') navigate(-1)
      else if (e.key === 'ArrowRight') navigate(1)
      else if (!canZoom) return
      else if (e.key === '0') reset()
      else if (e.key === '1') adjust('original')
      else if (e.key === '+' || e.key === '=') adjust(STEP)
      else if (e.key === '-') adjust(1 / STEP)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, adjust, canZoom, reset])

  const openMenu = (): void => { void window.api.galleryContextMenu(shown) }
  const fail = (): void => {
    setFailed(true)
    setNatural(null)
    reset()
  }

  return (
    <div className="viewer">
      <div className="viewer-bar">
        <div className="viewer-file">
          <Icon name={isVideo ? 'play' : 'gallery'} size={18} />
          <span className="viewer-name" title={name}>{name}</span>
          {natural && <span className="viewer-resolution">{natural.w} × {natural.h}</span>}
        </div>
        <div className="viewer-actions">
          {!isVideo && !failed && (
            <div className="viewer-zoom" role="group" aria-label="图片缩放">
              <button className="win-btn" aria-label="缩小" title="缩小（−）"
                disabled={!canZoom || view.zoom <= min} onClick={() => adjust(1 / STEP)}>
                <Icon name="minus" size={18} />
              </button>
              <button className="win-btn viewer-percent" aria-label="按原始大小查看"
                title="按原始大小查看（1）" disabled={!canZoom} onClick={() => adjust('original')}>
                {canZoom ? zoomLabel(scale) : '—'}
              </button>
              <button className="win-btn" aria-label="放大" title="放大（+）"
                disabled={!canZoom || view.zoom >= max} onClick={() => adjust(STEP)}>
                <Icon name="plus" size={18} />
              </button>
              <button className="win-btn" aria-label="适应窗口" title="适应窗口（0 或双击画面）"
                disabled={!canZoom} onClick={reset}>
                <Icon name="fit" size={18} />
              </button>
            </div>
          )}
          <button className="win-btn" title={isVideo ? '在文件夹中显示' : '更多操作（显示位置、复制图片）'}
            aria-label="更多操作" onClick={openMenu}>
            <Icon name="more" size={20} />
          </button>
          <button className="win-btn close" title="关闭（Esc）" aria-label="关闭查看器"
            onClick={() => void window.api.windowClose()}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>
      <div
        ref={stageRef} className="viewer-stage" role="group"
        aria-label={isVideo ? '视频播放区' : '图片查看区，滚轮缩放，拖动平移，双击适应窗口'}
        data-dragging={dragging || undefined}
        onPointerDown={(e) => {
          if (!canZoom || !e.isPrimary || e.button !== 0 || (e.target as Element).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }
          setDragging(true)
        }}
        onPointerMove={(e) => {
          if (!drag.current || !natural || !e.isPrimary) return
          const x = e.clientX - drag.current.x, y = e.clientY - drag.current.y
          setView(current => visibleView({ ...current, x, y }, natural, stage))
        }}
        onLostPointerCapture={endDrag}
        onDoubleClick={(e) => {
          if (canZoom && !(e.target as Element).closest('button')) reset()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          openMenu()
        }}
      >
        {([-1, 1] as const).map(delta => {
          const previous = delta < 0
          const label = previous ? '上一张（←）' : '下一张（→）'
          return (
            <button key={delta} className={'viewer-nav ' + (previous ? 'prev' : 'next')}
              data-idle={!controls || undefined} title={label} aria-label={label}
              onClick={() => navigate(delta)}>
              <Icon name={previous ? 'chevronLeft' : 'chevronRight'} size={22} />
            </button>
          )
        })}
        {failed ? (
          <div className="empty viewer-error" role="status">
            <span className="empty-icon"><Icon name={isVideo ? 'play' : 'gallery'} size={30} /></span>
            <strong className="empty-title">{isVideo ? '视频无法播放' : '图片无法打开'}</strong>
            <p>请检查文件是否已移动，或尝试重新加载。</p>
            <button className="btn" aria-label="重新加载" onClick={() => setFailed(false)}>重新加载</button>
          </div>
        ) : isVideo ? (
          <video
            key={shown} className="viewer-img" src={fileUrl(shown)} aria-label={`视频 ${name}`}
            controls autoPlay loop muted playsInline
            onLoadedMetadata={({ currentTarget: video }) => setNatural({ w: video.videoWidth, h: video.videoHeight })}
            onError={fail}
          />
        ) : (
          <img
            key={shown} className="viewer-img" src={fileUrl(shown)} alt={name} draggable={false}
            onLoad={({ currentTarget: image }) => setNatural({ w: image.naturalWidth, h: image.naturalHeight })}
            onError={fail}
            style={{
              width: natural?.w, height: natural?.h,
              visibility: ready ? 'visible' : 'hidden',
              transform: `translate(${view.x}px, ${view.y}px) scale(${scale})`
            }}
          />
        )}
      </div>
    </div>
  )
}
