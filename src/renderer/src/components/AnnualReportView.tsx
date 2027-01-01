import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DEFAULT_PARALLAX, parallaxBleed, parallaxOffsets } from '@shared/parallax'
import type { AppEntry } from '@shared/types'
import { annualSnapshot } from '../annualSnapshot'
import './annualReport.css'

// The report always uses one flat image with the launcher's default travel.
const settings = { ...DEFAULT_PARALLAX, mode: 'single' as const, foreground: 0 }
const { backX, backY } = parallaxOffsets(settings, 1, 1)
const depth = { backX, backY, bleed: parallaxBleed(0, 0, settings) }

interface Props {
  apps: AppEntry[]
  currentId: string | null
  onClose: () => void
}

export default function AnnualReportView({ apps, currentId, onClose }: Props) {
  const surface = useRef<HTMLElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [closing, setClosing] = useState(false)
  const [documentSource, setSource] = useState('')
  const [currentYear] = useState(() => new Date().getFullYear())
  const [selected, setSelected] = useState(currentYear)
  const firstYear = useRef(currentYear)
  const [ready, setReady] = useState<{year:number}>()
  const [opening] = useState(() => ({apps,currentId}))
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    void import('../annual/document').then(module => setSource(module.reportDocument()))
    const previous = document.activeElement
    const behind = document.querySelector<HTMLElement>('.app-anim')
    if (behind) behind.inert = true
    return () => {
      if (behind) behind.inert = false
      if (previous instanceof HTMLElement) previous.focus({preventScroll:true})
    }
  }, [])

  // Retain the frame and the launcher's focus guard until the exit completes.
  // With reduced motion there are no transitions to wait for.
  useLayoutEffect(() => {
    if (!closing || !surface.current) return
    let mounted = true
    const effects = surface.current.getAnimations()
    void Promise.allSettled(effects.map(effect => effect.finished)).then(() => {
      if (mounted) close.current()
    })
    return () => { mounted = false }
  }, [closing])

  useEffect(() => {
    if (closing) return
    const target = frame.current?.contentWindow
    if (ready?.year !== selected || !target) return
    const controller = new AbortController()
    const { port1, port2 } = new MessageChannel()
    target.postMessage('kevin-annual', '*', [port2])
    port1.postMessage({type:'opening',year:selected,currentYear,depth})
    frame.current?.focus()
    let saving = false
    let year: number | undefined
    port1.onmessage = async ({data}) => {
      if (data?.type === 'close') return setClosing(true)
      if (data?.type === 'year') {
        if (Number.isInteger(data.year) && data.year >= firstYear.current && data.year <= currentYear) {
          setSelected(data.year)
        }
        return
      }
      if (data?.type !== 'save' || !year || saving || !(data.png instanceof Uint8Array)) return
      saving = true
      try {
        const saved = await window.api.saveAnnualReport(year, data.png)
        port1.postMessage({type:'saved', saved})
      } catch {
        port1.postMessage({type:'saved', failed:true})
      } finally {
        saving = false
      }
    }
    const progress = (message: string) => port1.postMessage({type:'progress',message})
    void annualSnapshot(opening.apps,opening.currentId,selected,controller.signal,progress).then(snapshot => {
      if (controller.signal.aborted) return
      // Keep years already discovered if a store is temporarily unavailable on a later read.
      firstYear.current = Math.min(firstYear.current, snapshot.report.firstYear)
      snapshot.report.firstYear = firstYear.current
      year = snapshot.report.year
      port1.postMessage({type:'report', ...snapshot})
    }).catch(() => {
      if (!controller.signal.aborted) port1.postMessage({type:'error'})
    })
    return () => {
      controller.abort()
      port1.close()
    }
  }, [ready,opening,selected,currentYear,closing])

  return (
    <section ref={surface} className="annual-view" data-open={!!ready && !closing} role="dialog" aria-modal="true" aria-label="年度游戏报告"
      onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) setClosing(true) }}>
      {documentSource && <iframe key={selected} ref={frame} title="年度游戏报告" sandbox="allow-scripts" srcDoc={documentSource}
        onLoad={() => setReady({year:selected})} />}
    </section>
  )
}
