import { useCallback, useEffect, useRef, useState } from 'react'
import type { AddonId } from '@shared/types'
import type { GameDiscoveryCandidate, GameDiscoveryMode } from '@shared/gameDiscovery'

interface SearchState {
  addonId: AddonId
  mode: GameDiscoveryMode | 'manual'
  candidates: GameDiscoveryCandidate[]
  searching: boolean
  message: string
}

export function useInstalledGameSuggestions(addonId: AddonId | '') {
  const [state, setState] = useState<SearchState | null>(null)
  const settled = useRef<SearchState | null>(null)
  const active = useRef<{ id: string; unsubscribe: () => void } | null>(null)

  const cancel = useCallback(() => {
    const request = active.current
    if (!request) return
    active.current = null
    request.unsubscribe()
    void window.api.gameDiscoveryCancel(request.id).catch(console.error)
  }, [])

  const scan = useCallback((mode: GameDiscoveryMode, refresh: boolean) => {
    cancel()
    if (!addonId) return
    const id = crypto.randomUUID()
    const previous = settled.current?.addonId === addonId ? settled.current.candidates : []
    const update = (candidates: GameDiscoveryCandidate[], searching: boolean, message: string): void => {
      if (active.current?.id !== id) return
      const next = { addonId, mode, candidates, searching, message }
      setState(next)
      if (!searching) settled.current = next
    }
    const unsubscribe = window.api.onGameDiscoveryProgress((sender, progress) => {
      if (sender !== id) return
      update(progress.candidates, true, progress.phase === 'quick'
        ? '正在核对 Windows 安装记录和常见位置…'
        : `正在遍历本机磁盘，已检查 ${progress.directories} 个目录…`)
    })
    active.current = { id, unsubscribe }
    update(previous, true, '正在核对 Windows 安装记录和常见位置…')
    void window.api.gameDiscoveryScan({ addonId, mode, requestId: id, refresh }).then(next => {
      const candidates = next.candidates.filter(item => item.game === addonId)
      const count = candidates.length
      const message = count > 1 ? `找到 ${count} 份安装，请选择要使用的副本。`
        : count ? '已找到安装，可核对后添加。'
        : mode === 'quick' ? '安装记录和常见位置中没有找到这款游戏。可深度查找未登记或已移动的副本。'
        : '已检查的磁盘位置中没有找到这款游戏，可手动填写。'
      const issue = next.coverage?.issues[0]
      const coverage = next.coverage && !next.coverage.complete
        ? ` 有 ${next.coverage.issueCount} 处未能检查。${issue ? issue.path + '（' + issue.reason + '）' : ''}` : ''
      update(candidates, false, [message + coverage, ...next.warnings].join(' '))
    }, error => update(previous, false, `查找失败，可重试或手动填写。${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        if (active.current?.id !== id) return
        unsubscribe()
        active.current = null
      })
  }, [addonId, cancel])

  useEffect(() => {
    settled.current = null
    setState(null)
    scan('quick', false)
    return cancel
  }, [scan, cancel])

  const useManual = (): void => {
    cancel()
    if (addonId) {
      const next = { addonId, mode: 'manual' as const, candidates: [], searching: false, message: '已切换到手动填写。' }
      settled.current = next
      setState(next)
    }
  }

  return {
    result: state?.addonId === addonId ? state : null,
    scan: (mode: GameDiscoveryMode) => scan(mode, true),
    cancelDeep: () => {
      cancel()
      if (settled.current) setState(settled.current)
      else useManual()
    },
    useManual
  }
}
