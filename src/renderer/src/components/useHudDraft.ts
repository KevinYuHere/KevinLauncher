import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { hudEdits } from '../hudEditSession'
import {
  type HudSettingsConfig,
  normalizeHudSettings,
  type HudCopySource,
  buildHudCopySources,
  planHudCopyApply,
  errorText,
  type KevinHudSettingsProps
} from './kevinHudSettingsModel'
import { useHudPreview } from './useHudPreview'

export function useHudDraft(props: KevinHudSettingsProps, open: boolean) {
  const { appId, config, updatedAt, onSave } = props
  const storedConfig = useMemo(() => normalizeHudSettings(config), [config])
  const [savedDraft, setDraft] = useState(() => hudEdits.current(appId, storedConfig, updatedAt))
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = useState('')
  const [copyOpen, setCopyOpen] = useState(false)
  /** `null` until a successful read; `[]` means every other app uses defaults. */
  const [copySources, setCopySources] = useState<HudCopySource[] | null>(null)
  const [copySourceId, setCopySourceId] = useState('')
  const [copyLoading, setCopyLoading] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [copyNotice, setCopyNotice] = useState('')
  const copyRequestRef = useRef(0)

  const appIdRef = useRef(appId)
  const draftRef = useRef(savedDraft)
  const revisionRef = useRef(0)
  const dirtyRef = useRef(false)
  const mountedRef = useRef(true)
  const storedConfigKeyRef = useRef<string>()
  if (storedConfigKeyRef.current === undefined) storedConfigKeyRef.current = JSON.stringify(storedConfig)
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const { resetPreview, scheduleLiveUpdate, ...preview } = useHudPreview(props, appIdRef, draftRef, open)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      copyRequestRef.current += 1
    }
  }, [])

  const pendingCountRef = useRef(0)
  const flushSave = useCallback((target: string, next: HudSettingsConfig, revision: number) => {
    pendingCountRef.current++
    setSaveState('saving')
    setSaveError('')
    // Deliver immediately, including a final slider event just before quit.
    // The main process coalesces writes and waits for them during shutdown.
    return hudEdits.save(target, next, onSaveRef.current).then(() => {
      if (!mountedRef.current || appIdRef.current !== target || revision !== revisionRef.current) return
      dirtyRef.current = false
      setSaveState('saved')
      return true
    }, error => {
      if (!mountedRef.current || appIdRef.current !== target || revision !== revisionRef.current) return
      setSaveState('error')
      setSaveError(errorText(error, '保存 KEVIN HUD 设置失败'))
      return false
    }).finally(() => {
      if (appIdRef.current === target) pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
    })
  }, [])

  // App switch (defensive: ModuleManagerView also keys this component by app id).
  useEffect(() => {
    if (appIdRef.current === appId) return
    resetPreview()
    appIdRef.current = appId
    revisionRef.current = 0
    pendingCountRef.current = 0
    dirtyRef.current = false
    storedConfigKeyRef.current = JSON.stringify(storedConfig)
    const next = hudEdits.current(appId, storedConfig, updatedAt)
    draftRef.current = next
    setDraft(next)
    setSaveState('idle')
    setSaveError('')
    setCopyOpen(false)
    setCopySources(null)
    setCopySourceId('')
    setCopyLoading(false)
    setCopyError('')
    setCopyNotice('')
    copyRequestRef.current += 1
  }, [appId, storedConfig, updatedAt, resetPreview])

  // Adopt an external update only when the user has no unsaved edit in flight.
  useEffect(() => {
    const normalized = hudEdits.current(appId, storedConfig, updatedAt)
    const key = JSON.stringify(normalized)
    if (key === storedConfigKeyRef.current) return
    storedConfigKeyRef.current = key
    if (dirtyRef.current || pendingCountRef.current > 0) return
    draftRef.current = normalized
    setDraft(normalized)
  }, [appId, storedConfig, updatedAt])

  const commitDraft = useCallback((next: HudSettingsConfig, revision: number) => {
    revisionRef.current = revision
    dirtyRef.current = true
    draftRef.current = next
    setDraft(next)
    const saved = flushSave(appIdRef.current, next, revision)
    scheduleLiveUpdate()
    return saved
  }, [flushSave, scheduleLiveUpdate])

  const persistDraft = useCallback((next: HudSettingsConfig) => {
    void commitDraft(normalizeHudSettings(next), revisionRef.current + 1)
  }, [commitDraft])

  const loadCopySources = useCallback(async (): Promise<void> => {
    const targetAppId = appIdRef.current
    const request = ++copyRequestRef.current
    const isCurrent = () => mountedRef.current && request === copyRequestRef.current && appIdRef.current === targetAppId
    setCopyLoading(true)
    setCopyError('')
    setCopyNotice('')
    try {
      const apps = await window.api.listApps()
      if (!isCurrent()) return
      const sources = buildHudCopySources(apps.map((item) => ({
        ...item,
        kevinHud: hudEdits.current(item.id, normalizeHudSettings(item.kevinHud), item.updatedAt)
      })), targetAppId)
      setCopySources(sources)
      setCopySourceId(sources.length > 0 ? sources[0].id : '')
    } catch (error) {
      if (!isCurrent()) return
      setCopySources(null)
      setCopySourceId('')
      setCopyError(errorText(error, '读取应用列表失败'))
    } finally {
      if (isCurrent()) setCopyLoading(false)
    }
  }, [])

  const toggleCopyPanel = (): void => {
    if (copyOpen) {
      setCopyOpen(false)
      return
    }
    setCopyOpen(true)
    if (copySources === null && !copyLoading) void loadCopySources()
  }

  const applyCopy = (): HudSettingsConfig | undefined => {
    if (copyLoading) return
    const source = copySources?.find((candidate) => candidate.id === copySourceId)
    if (!source) return
    const targetAppId = appIdRef.current
    const plan = planHudCopyApply(hudEdits.current(source.id, source.config), revisionRef.current)
    setCopyError('')
    setCopyNotice('正在保存…')
    void commitDraft(plan.config, plan.revision).then((saved) => {
      if (!mountedRef.current || targetAppId !== appIdRef.current || revisionRef.current !== plan.revision) return
      setCopyNotice(saved ? `已应用「${source.name}」的设置` : '保存失败，请重试')
    })
    return plan.config
  }

  useEffect(() => {
    if (!open) setCopyOpen(false)
  }, [open])

  return {
    savedDraft, draftRef, persistDraft, saveState, saveError, ...preview,
    copy: {
      state: {
        open: copyOpen, loading: copyLoading, error: copyError,
        sources: copySources, selectedId: copySourceId, notice: copyNotice
      },
      toggle: toggleCopyPanel,
      select: (value: string) => {
        setCopySourceId(value)
        setCopyNotice('')
      },
      reset: () => {
        setCopyOpen(false)
        setCopyNotice('')
      },
      reload: () => void loadCopySources(),
      apply: applyCopy
    }
  }
}
