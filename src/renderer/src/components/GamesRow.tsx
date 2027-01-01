import { useLayoutEffect, useRef, type ReactElement } from 'react'
import type { AppEntry } from '@shared/types'
import { iconUrl } from '../media'
import Icon from './Icon'
import Sortable from './Sortable'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

interface GamesRowProps {
  dailyActive?: boolean
  onDaily?: () => void
  apps: AppEntry[]
  currentId: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  onReorder: (ids: string[]) => void
  /** Called once a chip drag has fully settled (so the row can auto-collapse). */
  onDragEnd?: () => void
}

/**
 * The top-left game chips. Drag-sorting uses the shared `Sortable` (jelly +
 * animated yield + FLIP), so it behaves identically to every other sortable in
 * the app.
 */
export default function GamesRow({
  apps, dailyActive, onDaily,
  currentId,
  onSelect,
  onAdd,
  onReorder,
  onDragEnd
}: GamesRowProps): ReactElement {
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = viewport.current
    if (!row) return
    const markEdges = () => {
      const end = row.scrollWidth - row.clientWidth
      if (end <= 1) {
        row.removeAttribute('data-overflow')
        return
      }
      const edge = row.scrollLeft <= 1 ? 'right' : row.scrollLeft >= end - 1 ? 'left' : 'both'
      if (row.dataset.overflow !== edge) row.dataset.overflow = edge
    }
    const reveal = () => {
      markEdges()
      if (!row.hasAttribute('data-overflow') || row.clientWidth < 90) return
      const active = row.querySelector('.game-chip.active')
      if (!active || row.closest('.collapsed') || row.querySelector('.sortable-dragging')) return
      const bounds = row.getBoundingClientRect()
      const chip = active.getBoundingClientRect()
      const start = chip.left - bounds.left - 16
      const end = chip.right - bounds.right + 16
      if (start < 0 || end > 0) row.scrollLeft += start < 0 ? start : end
      markEdges()
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(row)
    row.addEventListener('scroll', markEdges, { passive: true })
    return () => {
      observer.disconnect()
      row.removeEventListener('scroll', markEdges)
    }
  }, [apps.length, !!onDaily, currentId, dailyActive])
  return (
    <div className="games" ref={viewport} onWheel={event => {
      const row = event.currentTarget
      if (row.hasAttribute('data-overflow') && !event.deltaX) row.scrollLeft += event.deltaY
    }}>
      {onDaily && <button className={'game-chip daily-chip' + (dailyActive ? ' active' : '')} onClick={onDaily}
        title="日常中心" aria-label="日常中心" aria-current={dailyActive ? 'page' : undefined}>
        <Icon name="check" size={23} />
      </button>}
      <Sortable
        orientation="horizontal"
        scrollRef={viewport}
        dragWhole
        items={apps}
        getKey={(app) => app.id}
        onReorder={onReorder}
        onDragEnd={onDragEnd}
        renderItem={(app, _index, handle) => {
          const icon = iconUrl(app.iconFile)
          return (
            <button
              draggable={false}
              className={`game-chip${app.id === currentId ? ' active' : ''}${handle.dragging ? ' dragging' : ''}`}
              title={`${app.name}（拖动可排序）`}
              aria-label={`${app.name}${app.id === currentId ? '（当前应用）' : ''}，拖动可排序`}
              aria-current={app.id === currentId ? 'page' : undefined}
              onClick={() => onSelect(app.id)}
              onPointerDown={handle.onPointerDown}
            >
              {icon ? (
                <img src={icon} alt="" draggable={false} />
              ) : (
                <span>{(graphemes.segment(app.name.trim()).containing(0)?.segment ?? '?').toUpperCase()}</span>
              )}
            </button>
          )
        }}
      />
      <button className="game-add" aria-label="添加应用" title="添加应用" onClick={onAdd}>
        <Icon name="plus" size={20} />
      </button>
    </div>
  )
}
