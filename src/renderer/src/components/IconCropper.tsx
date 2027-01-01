import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useOpenOrigin } from './useOpenOrigin'
import { useDialogFocus } from './useDialogFocus'
import {
  FIT_VIEW, cropView, imageRect, scaleAt, zoomLabel, type ImageView, type Size
} from '../gallery/viewport'
import Icon from './Icon'

interface IconCropperProps {
  source: string
  onCancel: () => void
  onConfirm: (dataUrl: string) => void
}

// Keep the previous 260-unit crop, keyboard steps and maximum magnification.
// Resize only the preview. The selected pixels never depend on window size.
const FRAME = { w: 260, h: 260 }
const OUTPUT = 256
const MAX_ZOOM = 6 * 380 / FRAME.w
const percent = (n: number): string => (n / FRAME.w) * 100 + '%'

export default function IconCropper({ source, onCancel, onConfirm }: IconCropperProps): ReactElement {
  const [natural, setNatural] = useState<Size | null>(null)
  const [view, setView] = useState(FIT_VIEW)
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState('')
  const modalRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; scale: number; view: ImageView } | null>(null)
  useOpenOrigin(modalRef)
  const requestCancel = (): void => {
    if (closing) return
    setClosing(true)
    window.setTimeout(onCancel, 180)
  }
  useDialogFocus(modalRef, true, requestCancel)

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !natural) return
    const wheel = (event: WheelEvent): void => {
      event.preventDefault()
      const box = boxRef.current?.getBoundingClientRect()
      if (!box?.width || drag.current) return
      const x = ((event.clientX - box.left) / box.width - .5) * FRAME.w
      const y = ((event.clientY - box.top) / box.height - .5) * FRAME.h
      setView(prev => {
        const zoom = Math.min(MAX_ZOOM, Math.max(1, prev.zoom * Math.exp(-event.deltaY * .0015)))
        return cropView(scaleAt(prev, zoom, x, y), natural, FRAME)
      })
    }
    stage.addEventListener('wheel', wheel, { passive: false })
    return () => stage.removeEventListener('wheel', wheel)
  }, [natural])

  const rect = natural && imageRect(view, natural, FRAME)
  const confirm = (): void => {
    const image = imgRef.current
    if (!rect || !image || closing) return
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = OUTPUT
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setError('暂时无法生成图标')
      return
    }
    ctx.scale(OUTPUT / FRAME.w, OUTPUT / FRAME.h)
    ctx.drawImage(image, rect.left, rect.top, rect.width, rect.height)
    onConfirm(canvas.toDataURL('image/png'))
  }

  return (
    <div className={`modal-mask${closing ? ' closing' : ''}`}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="裁剪图标"
        tabIndex={-1}
        className={`modal wallpaper-region crop-dialog${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <h2>裁剪图标</h2>
          <button className="modal-close" aria-label="关闭图标裁剪" onClick={requestCancel}>
            <Icon name="close" size={20} />
          </button>
        </div>
        {error ? (
          <div className="empty" role="status">
            <span className="empty-icon" aria-hidden="true"><Icon name="gallery" size={28} /></span>
            <div className="empty-title">{error}</div>
            <p>原图标已保留。返回后可以换一张图片。</p>
          </div>
        ) : (
          <div className="modal-body">
            <div
              ref={stageRef}
              className="crop-stage"
              tabIndex={rect ? 0 : -1}
              role="group"
              aria-label="裁剪区域，拖动图片或使用方向键移动位置，按住 Shift 可加速"
              onKeyDown={(e) => {
                if (!natural) return
                const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
                if (!move) return
                e.preventDefault()
                const step = e.shiftKey ? 16 : 4
                setView(prev => cropView({ ...prev, x: prev.x + move[0] * step, y: prev.y + move[1] * step }, natural, FRAME))
              }}
              onPointerDown={e => {
                const box = boxRef.current
                if (!natural || !box || e.button !== 0 || !e.isPrimary) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, scale: FRAME.w / box.getBoundingClientRect().width, view }
              }}
              onPointerMove={e => {
                const start = drag.current
                if (!natural || !start || e.pointerId !== start.id) return
                setView(cropView({
                  zoom: start.view.zoom,
                  x: start.view.x + (e.clientX - start.x) * start.scale,
                  y: start.view.y + (e.clientY - start.y) * start.scale
                }, natural, FRAME))
              }}
              onLostPointerCapture={e => { if (e.pointerId === drag.current?.id) drag.current = null }}
            >
              <div className="crop-box" ref={boxRef}>
                <img
                  ref={imgRef}
                  className="crop-img"
                  src={source}
                  alt=""
                  draggable={false}
                  style={rect ? {
                    left: percent(rect.left), top: percent(rect.top),
                    width: percent(rect.width), height: percent(rect.height)
                  } : { visibility: 'hidden' }}
                  onLoad={e => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                  onError={() => setError('无法读取这张图片')}
                />
              </div>
            </div>
            <div className="crop-zoom">
              <span>缩放</span>
              <input
                className="slider"
                type="range"
                aria-label="缩放"
                aria-valuetext={zoomLabel(view.zoom)}
                min={1}
                max={MAX_ZOOM}
                step={0.01}
                disabled={!natural}
                value={view.zoom}
                onChange={e => {
                  if (natural) setView(cropView(scaleAt(view, Number(e.target.value)), natural, FRAME))
                }}
              />
              <output>{zoomLabel(view.zoom)}</output>
              <button className="btn sm ghost" disabled={view.zoom === 1} onClick={() => setView(FIT_VIEW)}>重置</button>
            </div>
            <div className="crop-hint">拖动或用方向键移动图片，滚轮可缩放</div>
          </div>
        )}
        <div className="modal-footer">
          <button className="btn" onClick={requestCancel}>{error ? '返回' : '取消'}</button>
          {!error && (
            <button className="btn primary" disabled={!rect || closing} onClick={confirm}>
              使用此图标
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
