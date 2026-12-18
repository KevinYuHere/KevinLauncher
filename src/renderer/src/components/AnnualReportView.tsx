import { useEffect, useRef, useState } from 'react'
import type { AppEntry } from '@shared/types'
import { annualSnapshot } from '../annualSnapshot'
import { FIRST_REPORT_YEAR } from '@shared/annualReport'
import Select from './Select'
import Icon from './Icon'
import WindowControls from './WindowControls'
import './annualReport.css'

interface Props {
  apps: AppEntry[]
  currentId: string | null
  onClose: () => void
}

export default function AnnualReportView({ apps, currentId, onClose }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [documentSource, setSource] = useState('')
  const [currentYear] = useState(() => new Date().getFullYear())
  const [selected, setSelected] = useState(currentYear)
  const [ready, setReady] = useState<{year:number}>()
  const options = Array.from({length:currentYear-FIRST_REPORT_YEAR+1},(_,i) => ({
    value:String(currentYear-i), label:(currentYear-i)+' 年'
  }))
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

  useEffect(() => {
    const target = frame.current?.contentWindow
    if (ready?.year !== selected || !target) return
    const controller = new AbortController()
    const { port1, port2 } = new MessageChannel()
    target.postMessage('kevin-annual', '*', [port2])
    frame.current?.focus()
    let saving = false
    let year: number | undefined
    port1.onmessage = async ({data}) => {
      if (data?.type === 'close') return close.current()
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
    void annualSnapshot(opening.apps,opening.currentId,selected,controller.signal).then(snapshot => {
      if (controller.signal.aborted) return
      year = snapshot.report.year
      port1.postMessage({type:'report', ...snapshot})
    }).catch(() => {
      if (!controller.signal.aborted) port1.postMessage({type:'error'})
    })
    return () => {
      controller.abort()
      port1.close()
    }
  }, [ready,opening,selected])

  return (
    <section className="annual-view" role="dialog" aria-modal="true" aria-label="年度游戏报告"
      onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) onClose() }}>
      <div className="annual-titlebar">
        <button className="win-btn" onClick={onClose} title="退出报告（Esc）">
          <Icon name="chevronLeft" size={16} /> 返回启动器
        </button>
        <Select ariaLabel="报告年份" value={String(selected)} options={options} onChange={v => setSelected(Number(v))} />
        <WindowControls />
      </div>
      {documentSource && <iframe key={selected} ref={frame} title="年度游戏报告" sandbox="allow-scripts" srcDoc={documentSource}
        onLoad={() => setReady({year:selected})} />}
    </section>
  )
}
