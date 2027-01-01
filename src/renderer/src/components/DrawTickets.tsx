import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppEntry, GachaRecordPage, GachaStats, GalleryItem } from '@shared/types'
import { failureText, localTime } from '../format'
import { fileUrl } from '../media'
import { paintTicket } from '../drawTicket'
import Select from './Select'

export default function DrawTickets({ entry, stats, onToast }: {
  entry: AppEntry; stats: GachaStats; onToast: (message: string) => void
}) {
  const pools = stats.pools.filter(p => p.topRank && p.rankCounts?.[String(p.topRank)])
    .sort((a, b) => (b.lastTopTime ?? '').localeCompare(a.lastTopTime ?? ''))
  const [group, choose] = useState('')
  const pool = pools.find(p => p.group === group) ?? pools[0]
  const [page, setPage] = useState<GachaRecordPage>()
  const [offset, setOffset] = useState(0)
  const [selected, select] = useState(0)
  const [photo, setPhoto] = useState('')
  const [gallery, setGallery] = useState<GalleryItem[]>([])
  const [ready, setReady] = useState(false)
  const [appearance, setAppearance] = useState('')
  const [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const row = page?.records[selected]
  // The pack runtime decorates new cards on a later animation frame. Keep the
  // bitmap in step with both that pass and subsequent per-area theme changes.
  const hasPool = !!pool
  useEffect(() => {
    const target = canvas.current
    const card = target?.closest('.panel')
    if (!target || !card) return
    let frame = 0
    const sync = () => {
      frame = 0
      const style = getComputedStyle(target)
      setAppearance([style.getPropertyValue('--ticket-emblem'), style.getPropertyValue('--draw-color'), style.color].join('|'))
    }
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(sync)
    })
    observer.observe(card, { attributeFilter: ['data-kl-area', 'data-kl-optical', 'style'] })
    observer.observe(document.documentElement, { attributeFilter: ['data-special-cards', 'style'] })
    frame = requestAnimationFrame(sync)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [hasPool])
  useEffect(() => {
    if (!pool) return
    let active = true
    setPage(undefined)
    select(0)
    setError('')
    void window.api.gachaPage(entry.id, pool.group, false, offset, pool.topRank).then(next => {
      if (active) setPage(next)
    }).catch(e => active && setError(failureText(e, '读取纪念票失败')))
    return () => { active = false }
  }, [entry.id, pool, offset])
  const day = row?.time.slice(0, 10)
  const hasPhotos = !!(entry.screenshotDirectory || entry.savedPhotos?.length)
  useEffect(() => {
    if (!hasPhotos || !pool) return
    let active = true
    void window.api.galleryList(entry.id).then(items => {
      if (active) setGallery(items)
    }).catch(() => {})
    return () => { active = false }
  }, [entry.id, entry.screenshotDirectory, hasPhotos, hasPool])
  const photos = useMemo(() => day ? gallery.filter(item => Number.isFinite(item.mtimeMs) &&
    localTime(item.mtimeMs).slice(0, 10) === day).map(item => ({ value: fileUrl(item.path), label: item.name })) : [],
    [gallery, day])
  const background = photos.some(p => p.value === photo) ? photo : ''
  useEffect(() => { setPhoto('') }, [row])
  useEffect(() => {
    setReady(false)
    if (!appearance || !row || !pool || !page || !canvas.current) return
    const abort = new AbortController()
    setError('')
    void paintTicket(canvas.current, entry, pool, row, page.matched - page.offset - selected,
      abort.signal, background || undefined).then(image => {
      if (!abort.signal.aborted) {
        if (!image && background) setError('照片读取失败，已使用默认底图')
        setReady(true)
      }
    }).catch(() => { if (!abort.signal.aborted) setError('生成票根失败，请换一张图片再试') })
    return () => abort.abort()
  }, [entry, pool, page, row, selected, background, appearance])
  const save = async () => {
    try {
      const blob = await new Promise<Blob | null>(resolve => canvas.current!.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('编码失败')
      if (await window.api.saveDrawTicket(new Uint8Array(await blob.arrayBuffer()))) onToast('已保存纪念票根')
    } catch (e) { onToast(failureText(e, '保存纪念票失败')) }
  }
  if (!pool) return <section className="panel"><div className="empty">
    <b>✦　留一张票，等下一次相遇</b><p>有明确最高品级的记录会自动生成纪念票根。</p>
  </div></section>
  return <div className="draw-plan-layout">
    <section className="panel"><div className="panel-head"><b>收藏册</b><span className="hint">每个卡池独立编号</span></div>
      <div className="panel-body draw-form">
        <Select ariaLabel="票根卡池" options={pools.map(p => ({ value: p.group, label: p.bannerName }))}
          value={pool.group} onChange={v => { setOffset(0); choose(v) }} />
        <div className="ticket-shelf">{page?.records.map((r, index) => <button key={r.id}
          className={'btn ' + (index === selected ? 'primary' : 'ghost')} onClick={() => select(index)}>
          <b>{r.itemName || r.itemId}</b><span>{r.time.slice(0, 10)}</span>
        </button>)}</div>
        {page && page.matched > page.limit && <div className="page-actions">
          <button className="btn sm" disabled={!offset} onClick={() => setOffset(offset - page.limit)}>上一页</button>
          <button className="btn sm" disabled={offset + page.limit >= page.matched} onClick={() => setOffset(offset + page.limit)}>下一页</button>
        </div>}
      </div>
    </section>
    <section className="panel">
      <div className="panel-head"><b>出金纪念票根</b><button className="btn primary" disabled={!ready} onClick={() => void save()}>导出 PNG</button></div>
      <div className="panel-body draw-form">
        <canvas ref={canvas} width={1200} height={720} className="draw-ticket" style={{ visibility: ready ? 'visible' : 'hidden' }} />
        {error && <div role="alert">{error}</div>}
        {photos.length > 0 && <Select ariaLabel="选择同日截图" options={[{ value: '', label: '当前壁纸' }, ...photos]} value={background} onChange={setPhoto} />}
        <span className="hint">票面不印账号。分享前请检查背景图片中是否有 UID 和聊天信息。</span>
      </div>
    </section>
  </div>
}
