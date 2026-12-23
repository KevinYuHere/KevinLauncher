import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { isVideoFile } from '@shared/appEntry'
import { fileUrl } from './media'
import Icon from './components/Icon'

interface ViewerProps {
  path: string
}

const MIN_ZOOM = 0.1
const MAX_ZOOM = 12

export default function Viewer({ path }: ViewerProps): ReactElement {
  const [navPath, setNavPath] = useState<string | null>(null)
  const shown = navPath ?? path
  const name = shown.split(/[\\/]/).pop() ?? shown
  const isVideo = isVideoFile(name)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [stage, setStage] = useState({ w: 0, h: 0 })
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  // Reset when the image changes.
  useEffect(() => {
    setNatural(null)
    setZoom(1)
    setOffset({ x: 0, y: 0 })
  }, [shown])

  // Previous / next image (wraps), via the side buttons or the arrow keys.
  const navigate = useCallback((delta: number): void => {
    void window.api.galleryViewerNav(delta).then((next) => {
      if (next) setNavPath(next)
    })
  }, [])

  // Prev/next buttons fade out after 1s of no pointer movement; any move or a
  // hover shows them again.
  const [controls, setControls] = useState(true)
  const idleTimer = useRef(0)
  const poke = useCallback((): void => {
    setControls(true)
    window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => setControls(false), 1000)
  }, [])
  useEffect(() => {
    poke()
    window.addEventListener('mousemove', poke)
    return () => {
      window.removeEventListener('mousemove', poke)
      window.clearTimeout(idleTimer.current)
    }
  }, [poke])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowLeft') navigate(-1)
      else if (e.key === 'ArrowRight') navigate(1)
      else if (e.key === 'Escape') void window.api.windowClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  // Track the stage size.
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = (): void => setStage({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Base scale: fit the whole image inside the window (contain). This makes one
  // dimension exactly fill the window and the other stay inside it.
  const baseScale =
    natural && stage.w > 0 && stage.h > 0
      ? Math.min(stage.w / natural.w, stage.h / natural.h)
      : 1
  const scale = baseScale * zoom

  // Wheel zoom (non-passive so preventDefault works).
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const factor = Math.exp(-e.deltaY * 0.0015)
      setZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Drag to pan.
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      setOffset({ x: drag.ox + (e.clientX - drag.x), y: drag.oy + (e.clientY - drag.y) })
    }
    const onUp = (): void => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  const reset = useCallback((): void => {
    setZoom(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  return (
    <div className="viewer">
      <div className="viewer-bar">
        <span className="viewer-name">
          {name} · {Math.round(scale * 100)}%
        </span>
        <div className="viewer-actions">
          <button
            className="win-btn"
            title="适应窗口（双击画面也可以）"
            aria-label="适应窗口（双击画面也可以）"
            onClick={reset}
          >
            ⟲
          </button>
          <button
            className="win-btn"
            title="更多操作：在文件夹中显示；图片还可以复制"
            aria-label="更多操作：在文件夹中显示；图片还可以复制"
            onClick={() => void window.api.galleryContextMenu(shown)}
          >
            ⋯
          </button>
          <button
            className="win-btn close"
            title="关闭"
            aria-label="关闭查看器"
            onClick={() => void window.api.windowClose()}
          >
            &#x2715;
          </button>
        </div>
      </div>
      <div
        ref={stageRef}
        className="viewer-stage"
        role="group"
        aria-label={isVideo ? '视频播放区' : '图片查看区：滚轮缩放，拖动平移，双击适应窗口'}
        onMouseDown={(e) => {
          if (e.button !== 0) return
          dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
          setDragging(true)
          e.preventDefault()
        }}
        onDoubleClick={reset}
        onContextMenu={(e) => {
          e.preventDefault()
          void window.api.galleryContextMenu(shown)
        }}
      >
        <button
          className={`viewer-nav prev${controls ? '' : ' hidden'}`}
          title="上一张（←）"
          aria-label="上一张（左方向键）"
          onMouseEnter={poke}
          onClick={() => navigate(-1)}
        >
          <Icon name="chevronLeft" size={24} />
        </button>
        <button
          className={`viewer-nav next${controls ? '' : ' hidden'}`}
          title="下一张（→）"
          aria-label="下一张（右方向键）"
          onMouseEnter={poke}
          onClick={() => navigate(1)}
        >
          <Icon name="chevronRight" size={24} />
        </button>
        {isVideo ? (
          <video
            key={shown}
            className="viewer-img"
            src={fileUrl(shown)}
            aria-label={`视频 ${name}`}
            controls
            autoPlay
            loop
            muted
            playsInline
          />
        ) : (
          <img
            className="viewer-img"
            src={fileUrl(shown)}
            alt={name}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget
              setNatural({ w: img.naturalWidth, h: img.naturalHeight })
            }}
            style={{
              width: natural ? `${natural.w}px` : undefined,
              height: natural ? `${natural.h}px` : undefined,
              opacity: natural ? 1 : 0,
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              cursor: dragging ? 'grabbing' : 'grab'
            }}
          />
        )}
      </div>
    </div>
  )
}
