import { useLayoutEffect, useRef, useState } from 'react'
import type { AppEntry, AppearanceCopyGroup } from '@shared/types'
import CopyPanel, { type KevinHudCopyOption } from './KevinHudCopySettings'

export default function AppearanceCopySettings({
  entry,
  group,
  beforeCopy,
  onApplied,
  copying = false,
  copy
}: {
  entry: AppEntry
  group: AppearanceCopyGroup
  beforeCopy?: () => void
  onApplied?: (entry: AppEntry) => void
  copying?: boolean
  copy?: (sourceId: string) => Promise<AppEntry>
}) {
  const [open, setOpen] = useState(false)
  const [sources, setSources] = useState<KevinHudCopyOption[] | null>(null)
  const [selectedId, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [applying, setApplying] = useState(false)
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  useLayoutEffect(
    () => () => {
      request.current++
    },
    []
  )
  const load = async () => {
    const id = ++request.current
    setLoading(true)
    setError('')
    try {
      const list = (await window.api.listApps()).filter((app) => app.id !== entry.id)
      if (request.current !== id) return
      setSources(list.map(({ id, name }) => ({ id, name })))
      setSelected((previous) => (list.some((app) => app.id === previous) ? previous : (list[0]?.id ?? '')))
    } catch (reason) {
      if (request.current === id) setError(String(reason))
    } finally {
      if (request.current === id) setLoading(false)
    }
  }
  const apply = async () => {
    if (!selectedId || loading || applying || copying) return
    const id = ++request.current
    setApplying(true)
    setNotice('')
    setError('')
    try {
      beforeCopy?.()
      const updated = await (copy
        ? copy(selectedId)
        : window.api.copyAppAppearance(entry.id, selectedId, group))
      if (request.current !== id) return
      onApplied?.(updated)
      setNotice('已应用并保存')
    } catch (reason) {
      if (request.current === id) setError(String(reason))
    } finally {
      if (request.current === id) setApplying(false)
    }
  }
  return (
    <CopyPanel
      appName={entry.name}
      category={group === 'glass' ? '材质' : '壁纸'}
      panelId={'copy-' + group}
      state={{ open, sources, selectedId, notice, error, loading, applying: applying || copying }}
      actions={{
        onToggle: () => {
          setOpen(!open)
          if (!open && !sources) void load()
        },
        onSelect: (value) => {
          setSelected(value)
          setNotice('')
        },
        onReload: load,
        onApply: apply
      }}
    />
  )
}
