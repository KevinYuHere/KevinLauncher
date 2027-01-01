import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type ReactElement
} from 'react'
import type { AppEntry, GalleryItem } from '@shared/types'
import { galleryImageKey, subscribeThumbnail, type Thumb } from '../gallery/thumbs'
import { masonryLayout, verticalTile, visibleTiles, type TileBox } from '../gallery/masonry'
import { failureText, formatBytes, formatPhotoTime } from '../format'
import { showToast } from './toast'
import Icon from './Icon'
import ScrollText from './ScrollText'

const OVERSCAN = 420
const NO_ITEMS: GalleryItem[] = []

interface GalleryViewProps {
  entry: AppEntry
  active: boolean
  range?:{start:number;end:number}
  onClearRange: () => void
  onBack: () => void
  onEdit: () => void
}

function GalleryTile({
  item, paths, index, box, active, onAspect, onFocus, onKeyDown
}: {
  item: GalleryItem
  paths: string[]
  index: number
  box: TileBox
  active: boolean
  onAspect: (key: string, aspect: number) => void
  onFocus: () => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}): ReactElement {
  const [thumb, setThumb] = useState<Thumb | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!active) {
      setThumb(null)
      return
    }
    return subscribeThumbnail(item, (result) => {
      setThumb(result)
      setFailed(!result)
      if (result) onAspect(galleryImageKey(item), result.aspect)
    })
  }, [item, onAspect, active])
  const openActions = (): void => { void window.api.galleryContextMenu(item.path) }
  const date = formatPhotoTime(item.mtimeMs)
  const size = formatBytes(item.size)
  return (
    <button
      type="button"
      className="gallery-thumb"
      data-tile-index={index}
      data-slim={box.h < 64 || undefined}
      style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h }}
      aria-label={`查看 ${item.name}，${date}，${size}`}
      title={item.name}
      onFocus={onFocus}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault()
          openActions()
        } else onKeyDown(event)
      }}
      onClick={() => void window.api.galleryOpenViewer(paths, index)}
      onContextMenu={(event) => { event.preventDefault(); openActions() }}
    >
      {thumb ? (
        <>
          <img src={thumb.url} alt="" draggable={false} />
          <span className="thumb-caption" aria-hidden="true">
            <time>{date}</time><span>{size}</span>
          </span>
        </>
      ) : failed ? (
        <span className="thumb-placeholder">
          <Icon name="gallery" size={20} />
          <span>缩略图不可用</span>
        </span>
      ) : <span className="thumb-skeleton" aria-hidden="true" />}
    </button>
  )
}

export default function GalleryView({ entry, active, range, onClearRange, onBack, onEdit }: GalleryViewProps): ReactElement {
  const dir = entry.screenshotDirectory
  const hasSource = !!(dir || entry.savedPhotos?.length)
  const scope = JSON.stringify([entry.id, dir, entry.archivedAt, entry.savedPhotos?.length])
  const [listing, setListing] = useState<{ scope: string; items: GalleryItem[] }>()
  const [error, setError] = useState<{ scope: string; message: string }>()
  const [loading, setLoading] = useState(false)
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const [applyingSuggestion, setApplyingSuggestion] = useState(false)
  const [choosingDirectory, setChoosingDirectory] = useState(false)
  const [refreshNumber, setRefreshNumber] = useState(0)
  const pageRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ width: 0, top: 0, height: 0 })
  const [aspects, setAspects] = useState(new Map<string, number>())
  const pendingAspects = useRef(new Map<string, number>())
  const frame = useRef(0)
  const [focused, setFocused] = useState<number | null>(null)
  const pendingFocus = useRef<number | null>(null)
  const items = useMemo(()=>listing?.scope === scope ? range ? listing.items.filter(item=>item.mtimeMs>=range.start && item.mtimeMs<=range.end)
    : listing.items : NO_ITEMS,[listing,scope,range])
  const paths = useMemo(() => items.map((item) => item.path), [items])

  useEffect(() => {
    if (!hasSource) {
      setLoading(false)
      return
    }
    let current = true
    setLoading(true)
    setError(undefined)
    void window.api.galleryList(entry.id).then(
      (next) => { if (current) setListing({ scope, items: next }) },
      (reason: unknown) => {
        if (current) {
          setError({
            scope,
            message: failureText(
              reason,
              '读取截图目录失败。请确认目录存在且有访问权限，或到设置中重新选择截图目录。'
            )
          })
        }
      }
    ).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [entry.id, hasSource, scope, refreshNumber])

  // Offering a known folder is read-only and only applies when there is no
  // configured directory. The main process re-checks it again before saving.
  useEffect(() => {
    if (hasSource || !entry.addonId || entry.archivedAt) {
      setSuggestion(null)
      return
    }
    let current = true
    setSuggestion(null)
    void window.api.galleryScreenshotSuggestion(entry.id).then(
      (value) => { if (current) setSuggestion(value) },
      () => { if (current) setSuggestion(null) }
    )
    return () => { current = false }
  }, [entry.id, entry.addonId, entry.gameDirectory, hasSource, entry.archivedAt])

  const useSuggestedDirectory = async (): Promise<void> => {
    if (applyingSuggestion || choosingDirectory) return
    setApplyingSuggestion(true)
    try {
      await window.api.galleryUseScreenshotSuggestion(entry.id)
      showToast('已使用游戏截图目录')
    } catch (reason) {
      setSuggestion(null)
      showToast(failureText(reason, '使用游戏截图目录失败，请手动选择'))
    } finally {
      setApplyingSuggestion(false)
    }
  }

  const chooseDirectory = async (): Promise<void> => {
    if (applyingSuggestion || choosingDirectory) return
    setChoosingDirectory(true)
    try {
      const picked = await window.api.pickDirectory()
      if (!picked) return
      await window.api.updateApp(entry.id, { screenshotDirectory: picked })
      showToast('已设置截图目录')
    } catch (reason) {
      showToast(failureText(reason, '截图目录保存失败，请重新选择'))
    } finally {
      setChoosingDirectory(false)
    }
  }

  const onAspect = useCallback((key: string, aspect: number): void => {
    pendingAspects.current.set(key, aspect)
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      const pending = pendingAspects.current
      pendingAspects.current = new Map()
      setAspects((prev) => {
        let next: Map<string, number> | undefined
        for (const [key, value] of pending) {
          if (prev.get(key) === value) continue
          next ??= new Map(prev)
          next.set(key, value)
        }
        return next ?? prev
      })
    })
  }, [])

  useEffect(() => () => {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    pendingAspects.current.clear()
  }, [])

  useEffect(() => {
    const keys = new Set(items.map(galleryImageKey))
    setAspects(prev => {
      let next: Map<string, number> | undefined
      for (const key of prev.keys()) {
        if (keys.has(key)) continue
        next ??= new Map(prev)
        next.delete(key)
      }
      return next ?? prev
    })
  }, [items])

  const hasItems = items.length > 0
  const listingError = error?.scope === scope ? error : undefined
  const showGrid = Boolean(hasSource && hasItems && !listingError)
  useLayoutEffect(() => {
    const page = pageRef.current
    const grid = gridRef.current
    if (!showGrid || !page || !grid) return
    let frame = 0
    const measure = (): void => {
      frame = 0
      const top = page.getBoundingClientRect().top - grid.getBoundingClientRect().top
      const next = { width: grid.clientWidth, top, height: page.clientHeight }
      setViewport((prev) => prev.width === next.width && prev.top === next.top &&
        prev.height === next.height ? prev : next)
    }
    const queue = (): void => { if (!frame) frame = requestAnimationFrame(measure) }
    measure()
    const observer = new ResizeObserver(queue)
    observer.observe(page)
    observer.observe(grid)
    page.addEventListener('scroll', queue, { passive: true })
    return () => {
      page.removeEventListener('scroll', queue)
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [showGrid, scope])

  const layout = useMemo(() => masonryLayout(viewport.width,
    items.map((item) => aspects.get(galleryImageKey(item)) ?? 0)
  ), [items, aspects, viewport.width])
  const visible = visibleTiles(layout, viewport.top - OVERSCAN, viewport.top + viewport.height + OVERSCAN)
  if (focused !== null && layout.boxes[focused] && !visible.includes(focused)) {
    visible.push(focused)
    visible.sort((a, b) => a - b)
  }
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return
    const target = gridRef.current?.querySelector<HTMLButtonElement>(`[data-tile-index="${pendingFocus.current}"]`)
    if (target) {
      pendingFocus.current = null
      target.focus()
    }
  }, [focused])

  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = index + 1; break
      case 'ArrowLeft': next = index - 1; break
      case 'ArrowDown': next = verticalTile(layout, index, 1); break
      case 'ArrowUp': next = verticalTile(layout, index, -1); break
      case 'Home': next = 0; break
      case 'End': next = items.length - 1; break
      default: return
    }
    event.preventDefault()
    const target = Math.max(0, Math.min(items.length - 1, next))
    if (target !== index) {
      pendingFocus.current = target
      setFocused(target)
    }
  }

  return (
    <div className="page gallery-page" ref={pageRef}>
      <div className="page-header">
        <div>
          <h1 className="page-title"><span className="page-heading">{range ? '本次游戏截图' : '图库'}</span><ScrollText className="page-context" text={entry.name} revealOnFocus /></h1>
          <p className="page-subtitle" aria-live="polite">
            {hasSource
              ? listingError
                ? '读取失败'
                : loading
                  ? '正在读取截图…'
                  : `共 ${items.length} 张图片`
              : '未设置截图目录'}
          </p>
        </div>
        <div className="page-actions">
          {range && <button className="btn" onClick={onClearRange}>查看全部截图</button>}
          {dir && !(entry.archivedAt && entry.savedPhotos?.length) && (
            <button className="btn" onClick={() => void window.api.openPath(dir)}>
              打开截图文件夹
            </button>
          )}
          <button
            className="btn"
            disabled={!hasSource || loading}
            aria-label="刷新截图列表"
            onClick={() => setRefreshNumber((n) => n + 1)}
          >
            刷新
          </button>
          <button className="btn ghost page-back" onClick={onBack}>
            <Icon name="chevronLeft" size={16} />{entry.archivedAt ? '返回档案馆' : '返回主页'}</button>
        </div>
      </div>
      <div className="page-body" aria-busy={loading}>
        {!hasSource ? (
          <div className="panel"><div className="empty">
            <div className="empty-icon" aria-hidden="true"><Icon name="gallery" size={28} /></div>
            <div className="empty-title">还没有设置截图目录</div>
            {suggestion ? (
              <>
                <div>已核对到这个游戏的已知截图目录：</div>
                <div
                  style={{ marginTop: 6, overflowWrap: 'anywhere', wordBreak: 'break-all' }}
                  title={suggestion}
                >
                  {suggestion}
                </div>
                <div style={{ marginTop: 6 }}>
                  可以直接使用，也可以自己选择其它文件夹；不会自动改动已有的截图目录设置。
                </div>
                <div className="media-row" style={{ marginTop: 12, gap: 8, justifyContent: 'center' }}>
                  <button
                    className="btn primary"
                    disabled={applyingSuggestion || choosingDirectory}
                    onClick={() => void useSuggestedDirectory()}
                  >
                    {applyingSuggestion ? '正在使用…' : '使用游戏截图目录'}
                  </button>
                  <button
                    className="btn ghost"
                    disabled={applyingSuggestion || choosingDirectory}
                    onClick={() => void chooseDirectory()}
                  >
                    {choosingDirectory ? '正在选择…' : '选择其它目录…'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div>到「设置 → 高级设置 → 截图目录」选择游戏保存截图的文件夹，就能在这里浏览。</div>
                <button className="btn primary" style={{ marginTop: 12 }} onClick={onEdit}>打开设置</button>
              </>
            )}
          </div></div>
        ) : listingError ? (
          <div className="panel"><div className="empty" role="alert">
            <div className="empty-title">无法读取截图目录</div>
            <div>{listingError.message}</div>
            <button className="btn primary" style={{ marginTop: 12 }} onClick={onEdit}>{entry.archivedAt ? '返回档案馆' : '打开设置'}</button>
          </div></div>
        ) : !hasItems ? (
          <div className="panel"><div className="empty">
            <div className="empty-title">{loading || listing?.scope !== scope ? '正在读取截图…' : range ? '这次游玩期间没有截图' : '没有找到图片'}</div>
            {!loading && listing?.scope === scope && (
              <div>{range ? '可以点「查看全部截图」浏览其他时间保存的图片。' : '请确认截图目录正确，或截图保存后点「刷新」。支持 PNG、JPG、WebP 等常见图片格式。'}</div>
            )}
          </div></div>
        ) : (
          <div key="gallery-grid" className="gallery-grid" ref={gridRef} style={{ height: layout.height }}
            onBlur={(event) => {
              if (pendingFocus.current === null && !event.currentTarget.contains(event.relatedTarget)) setFocused(null)
            }}>
            {visible.map((index) => <GalleryTile
              key={galleryImageKey(items[index])}
              item={items[index]} paths={paths} index={index} box={layout.boxes[index]}
              active={active} onAspect={onAspect}
              onFocus={() => setFocused(index)} onKeyDown={(event) => navigate(event, index)}
            />)}
          </div>
        )}
      </div>
    </div>
  )
}
