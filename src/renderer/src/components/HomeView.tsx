import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import {
  DEFAULT_HOME_MODULE,
  HOME_MODULES,
  type AddonDescriptor,
  type AppEntry,
  type HomeModuleId,
  type HomeModuleState,
  type IdentityVInstallerRef,
  type LinkedLaunch,
  type UpdateInfo,
  type UpdateStatus
} from '@shared/types'
import { useJellyDrag } from '../drag/useJellyDrag'
import { HomeExtensionModules } from '../theme/moduleRuntime'
import { useLongPress } from '../drag/useLongPress'
import { pushOut2D, rectsOverlap, type Rect, type Size } from '../drag/resolve'
import { homeAnchors, type HomeAnchor, type HomeMeasurements } from '../homeLayout'
import { showToast } from './toast'
import DownloadButton from './DownloadButton'
import { defaultLaunchMethod } from '@shared/appEntry'
import { gameControls, isIdentityVApp } from '../gameControls'
import LaunchDrawer, { type DrawerOption } from './LaunchDrawer'
import ScrollText from './ScrollText'
import Icon from './Icon'
import Ring from './Ring'
import HomeInsight from './HomeInsight'
import { formatBytes, formatEta, formatSpeed, formatPlayTime } from '../format'
import { useDownloadSpeed } from '../useDownloadSpeed'
import { homeModuleTextureKey } from '../theme/textureSession'

interface HomeViewProps {
  dynamic?: boolean
  daily?: boolean
  entry: AppEntry
  addon: AddonDescriptor | undefined
  windowVisible: boolean
  running: boolean
  starting?: boolean
  elapsedSec?: number
  activeSince?: string
  startedAt?: string
  totalSec: number
  updateInfo: UpdateInfo | undefined
  updateStatus: UpdateStatus | null
  /** Connected linked launches (global list; filtered per app below). */
  linkedLaunches: LinkedLaunch[]
  /** Runtime keys currently running (includes `linked:<id>` tasks). */
  runningKeys: string[]
  onLaunch: (methodId?: string) => void
  onStop: () => void
  onUpdateToggle: (installerRef?: IdentityVInstallerRef) => void
  onPreDownloadToggle: () => void
  onShowStats: () => void
  onWallpaperStep: (delta: number) => void
  onLaunchLinked: (id: string, el?: HTMLElement | null) => void
  onStopLinked: (id: string) => void
  onMoveModule: (moduleId: HomeModuleId, x: number, y: number) => void
  /** Called when a module cannot be placed (home full) so it can be hidden. */
  onModuleUnplaceable: (moduleId: HomeModuleId) => void
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}h ${pad(m)}m` : `${m}m ${pad(s)}s`
}

function formatTotal(totalSec: number): string {
  return totalSec > 0 ? formatPlayTime(totalSec) : '暂无记录'
}

const ZERO_SIZE: Size = { w: 0, h: 0 }
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

/**
 * A home module: jelly-draggable, positioned by px anchors (default) or stored
 * fractions. Uses the shared `useJellyDrag` (springy deformation, no rotation).
 */
function HomeModule({
  moduleId,
  state,
  measurements,
  anchor,
  live,
  shift,
  dragging,
  dragEnabled,
  raised,
  override,
  register,
  onDrag,
  onDrop,
  onCancel,
  children
}: {
  moduleId: HomeModuleId
  state: HomeModuleState
  measurements: HomeMeasurements
  anchor: HomeAnchor
  live: { x: number; y: number } | null
  shift: { x: number; y: number } | null
  dragging: boolean
  /** Extra gate that is ANDed with `state.draggable` (e.g. suspended while a picker is open). */
  dragEnabled?: boolean
  /** Lift above the launch drawer so it can cover the drawer's tucked edge. */
  raised?: boolean
  override: { left: number; top: number } | null
  register: (id: HomeModuleId, el: HTMLDivElement | null) => void
  onDrag: (id: HomeModuleId, dx: number, dy: number) => void
  onDrop: (id: HomeModuleId, dx: number, dy: number) => void
  onCancel: (id: HomeModuleId) => void
  children: ReactNode
}): ReactElement {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const attach = useCallback((el: HTMLDivElement | null) => {
    wrapRef.current = el
    register(moduleId, el)
  }, [moduleId, register])
  const stage = measurements.stage
  const box = measurements.modules[moduleId] ?? ZERO_SIZE
  const canDrag = state.draggable && (dragEnabled ?? true)

  const maxX = Math.max(0, stage.w - box.w)
  const maxY = Math.max(0, stage.h - box.h)
  const defaultLeft = anchor.left != null ? anchor.left : stage.w - box.w - (anchor.right ?? 0)
  const defaultTop = anchor.top != null ? anchor.top : stage.h - box.h - (anchor.bottom ?? 0)
  const baseLeft = state.x != null ? state.x * maxX : defaultLeft
  const baseTop = state.y != null ? state.y * maxY : defaultTop
  const settledLeft = override ? override.left : baseLeft
  const settledTop = override ? override.top : baseTop
  const left = live ? live.x : settledLeft
  const top = live ? live.y : settledTop
  const shifted = shift && (shift.x !== 0 || shift.y !== 0)

  const { onPointerDown } = useJellyDrag(wrapRef, {
    enabled: canDrag,
    mode: 'position',
    popScale: 1.2,
    maxStretch: 0.46,
    onDrag: (dx, dy) => onDrag(moduleId, dx, dy),
    onDrop: (dx, dy) => onDrop(moduleId, dx, dy),
    onCancel: () => onCancel(moduleId)
  })

  return (
    <div
      ref={attach}
      className={`home-module${canDrag ? ' draggable' : ''}${dragging ? ' dragging' : ''}${raised ? ' raised' : ''}`}
      data-texture-id={homeModuleTextureKey(moduleId)}
      data-appearance-target={'home.' + moduleId}
      data-appearance-name={HOME_MODULES.find(m => m.id === moduleId)?.name}
      style={{
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`,
        transform: !dragging && shifted ? `translate(${shift.x}px, ${shift.y}px)` : undefined
      }}
      onPointerDown={onPointerDown}
    >
      {children}
    </div>
  )
}

export default function HomeView({
  entry, dynamic, daily,
  addon,
  windowVisible,
  running,
  starting,
  elapsedSec,
  activeSince,
  startedAt,
  totalSec,
  updateInfo,
  updateStatus,
  linkedLaunches,
  runningKeys,
  onLaunch,
  onStop,
  onUpdateToggle,
  onPreDownloadToggle,
  onShowStats,
  onWallpaperStep,
  onLaunchLinked,
  onStopLinked,
  onMoveModule,
  onModuleUnplaceable
}: HomeViewProps): ReactElement {
  const [now, setNow] = useState(Date.now())
  const [measurements, setMeasurements] = useState<HomeMeasurements>({ stage: ZERO_SIZE, modules: {} })
  const linkedBar = linkedLaunches.some(item => item.showInGamesRow)
  const anchors = useMemo(() => homeAnchors(measurements, linkedBar), [measurements, linkedBar])
  const [live, setLive] = useState<Record<string, { x: number; y: number }>>({})
  const [shifts, setShifts] = useState<Record<string, { x: number; y: number }>>({})
  const [override, setOverride] = useState<Record<string, { left: number; top: number }>>({})
  const [dragId, setDragId] = useState<HomeModuleId | null>(null)
  const [picker, setPicker] = useState<{ kind: 'launch' | 'linked'; anchor: DOMRect; pointerId?: number } | null>(null)
  const [pickerClosing, setPickerClosing] = useState(false)
  const [pickHighlight, setPickHighlight] = useState<string | null>('default')
  const stageRef = useRef<HTMLDivElement>(null)
  const linkedBtnRef = useRef<HTMLButtonElement>(null)
  const refs = useRef<Partial<Record<HomeModuleId, HTMLDivElement | null>>>({})
  const prevVisible = useRef<string>('')

  const speed = useDownloadSpeed(updateStatus)
  const liveStart = activeSince ?? (elapsedSec === undefined ? startedAt : undefined)
  const liveElapsed = running && liveStart ? Math.max(0, now - Date.parse(liveStart)) : 0
  const elapsed = (elapsedSec ?? 0) * 1000 + liveElapsed

  const status = updateStatus
  const { primary, independent, preAvailable, progress, percent: stagePercent, paused, checking, extracting } =
    gameControls({ identityV: isIdentityVApp(entry), starting, running, info: updateInfo, status })
  const localStep = checking || (extracting && !status?.totalBytes)

  const remaining =
    speed > 0 && status && status.totalBytes > 0
      ? (status.totalBytes - status.downloadedBytes) / speed
      : null

  const mod = (id: HomeModuleId): HomeModuleState => ({
    ...DEFAULT_HOME_MODULE,
    ...(entry.homeModules?.[id] ?? {})
  })
  const info = mod('info')
  const playtime = mod('playtime')
  const showClock = windowVisible && running && playtime.visible && !!liveStart
  useEffect(() => {
    if (!showClock) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [showClock, liveStart])
  const launch = mod('launch')
  const wallpaper = mod('wallpaper')
  const linked = mod('linkedLaunch')

  // Linked launches associated with this app (in the app's own order).
  const appLinked = useMemo(
    () =>
      entry.linkedLaunchIds
        .map((id) => linkedLaunches.find((item) => item.id === id))
        .filter((item): item is LinkedLaunch => !!item),
    [entry.linkedLaunchIds, linkedLaunches]
  )
  const defaultLinkedId = useMemo(
    () =>
      appLinked.find((item) => item.id === entry.defaultLinkedLaunchId)?.id ??
      appLinked[0]?.id ??
      null,
    [appLinked, entry.defaultLinkedLaunchId]
  )
  const defaultLinked = appLinked.find((item) => item.id === defaultLinkedId) ?? null
  const linkedRunning = defaultLinkedId ? runningKeys.includes(`linked:${defaultLinkedId}`) : false
  const linkedLabel = linkedRunning
    ? '停止'
    : picker?.kind === 'linked'
      ? (defaultLinked?.name ?? '关联启动')
      : '关联启动'

  const stageSize = (): { w: number; h: number } => {
    const el = stageRef.current
    return { w: el?.clientWidth ?? window.innerWidth, h: el?.clientHeight ?? window.innerHeight }
  }
  const register = useCallback((id: HomeModuleId, el: HTMLDivElement | null): void => {
    refs.current[id] = el
  }, [])

  // Persist a resolved layout: the dragged module + any shoved modules.
  const persist = (moves: { id: HomeModuleId; x: number; y: number }[]): void => {
    const { w, h } = stageSize()
    for (const m of moves) {
      const el = refs.current[m.id]
      const mw = el?.offsetWidth ?? 0
      const mh = el?.offsetHeight ?? 0
      const fx = w - mw > 0 ? m.x / (w - mw) : 0
      const fy = h - mh > 0 ? m.y / (h - mh) : 0
      onMoveModule(m.id, Math.max(0, Math.min(1, fx)), Math.max(0, Math.min(1, fy)))
    }
  }

  const isVisible = (id: HomeModuleId): boolean => {
    if (!mod(id).visible) return false
    if (id === 'linkedLaunch' && appLinked.length === 0) return false
    return true
  }
  const visibleIds = (): HomeModuleId[] => HOME_MODULES.filter((m) => isVisible(m.id)).map((m) => m.id)

  // Base position captured once at drag start (the delta is relative to it).
  const baseRef = useRef<Partial<Record<HomeModuleId, { left: number; top: number }>>>({})
  const baseOf = (id: HomeModuleId, el: HTMLElement): { left: number; top: number } => {
    let base = baseRef.current[id]
    if (!base) {
      base = { left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0 }
      baseRef.current[id] = base
    }
    return base
  }

  const GAP = 14
  /** A module's *base* rect (its CSS position, ignoring any yield transform). */
  const baseRectOf = (id: HomeModuleId): Rect | null => {
    const el = refs.current[id]
    if (!el) return null
    return {
      id,
      x: parseFloat(el.style.left) || 0,
      y: parseFloat(el.style.top) || 0,
      w: el.offsetWidth,
      h: el.offsetHeight
    }
  }
  const yieldShifts = (id: HomeModuleId, target: Rect, w: number, h: number): void => {
    const others = visibleIds()
      .filter((o) => o !== id)
      .map((o) => baseRectOf(o))
      .filter((r): r is Rect => r !== null)
    const { moves } = pushOut2D(others, target, GAP, { w, h })
    const sh: Record<string, { x: number; y: number }> = {}
    for (const [mid, pos] of moves) {
      const r = others.find((o) => o.id === mid)
      if (r) sh[mid] = { x: pos.x - r.x, y: pos.y - r.y }
    }
    setShifts(sh)
  }

  const onDragModule = (id: HomeModuleId, dx: number, dy: number): void => {
    const el = refs.current[id]
    if (!el) return
    setDragId((prev) => prev ?? id)
    const base = baseOf(id, el)
    const { w, h } = stageSize()
    const maxX = Math.max(0, w - el.offsetWidth)
    const maxY = Math.max(0, h - el.offsetHeight)
    const nx = Math.max(0, Math.min(maxX, base.left + dx))
    const ny = Math.max(0, Math.min(maxY, base.top + dy))
    setLive((prev) => ({ ...prev, [id]: { x: nx, y: ny } }))
    yieldShifts(id, { id, x: nx, y: ny, w: el.offsetWidth, h: el.offsetHeight }, w, h)
  }

  const onCancelModule = (id: HomeModuleId): void => {
    if (!baseRef.current[id]) return
    delete baseRef.current[id]
    setLive((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setDragId(null)
    setShifts({})
  }

  const onDropModule = (id: HomeModuleId, dx: number, dy: number): void => {
    const el = refs.current[id]
    if (!el) return
    const base = baseOf(id, el)
    const { w, h } = stageSize()
    const maxX = Math.max(0, w - el.offsetWidth)
    const maxY = Math.max(0, h - el.offsetHeight)
    const nx = Math.max(0, Math.min(maxX, base.left + dx))
    const ny = Math.max(0, Math.min(maxY, base.top + dy))
    const target: Rect = { id, x: nx, y: ny, w: el.offsetWidth, h: el.offsetHeight }
    const others = visibleIds()
      .filter((o) => o !== id)
      .map((o) => baseRectOf(o))
      .filter((r): r is Rect => r !== null)
    const { moves, resolved } = pushOut2D(others, target, GAP, { w, h })

    onCancelModule(id)

    if (!resolved) {
      showToast('主页没有足够空间，请先隐藏或移开其它模块')
      return
    }
    const ov: Record<string, { left: number; top: number }> = { [id]: { left: nx, top: ny } }
    for (const [mid, pos] of moves) ov[mid] = { left: pos.x, top: pos.y }
    setOverride((prev) => ({ ...prev, ...ov }))
    const list: { id: HomeModuleId; x: number; y: number }[] = [{ id, x: nx, y: ny }]
    for (const [mid, pos] of moves) list.push({ id: mid as HomeModuleId, x: pos.x, y: pos.y })
    persist(list)
  }

  // A module's own size changed (e.g. the launch button widens when an update /
  // pre-download appears): push the neighbours away from it and persist.
  const reflowFrom = (id: HomeModuleId): void => {
    const el = refs.current[id]
    if (!el) return
    const target = baseRectOf(id)
    if (!target) return
    // Default anchors already wrap to fit. Saving them here would pin an
    // automatic layout to the window size at the time of the resize.
    if (visibleIds().every(key => {
      const saved = entry.homeModules?.[key]
      return saved?.x == null && saved?.y == null
    })) return
    const { w, h } = stageSize()
    const others = visibleIds()
      .filter((o) => o !== id)
      .map((o) => baseRectOf(o))
      .filter((r): r is Rect => r !== null)
    const { moves, resolved } = pushOut2D(others, target, GAP, { w, h })
    if (!resolved) return
    const list: { id: HomeModuleId; x: number; y: number }[] = []
    const ov: Record<string, { left: number; top: number }> = {}
    for (const [mid, pos] of moves) {
      const r = others.find((o) => o.id === mid)
      if (r && (Math.abs(pos.x - r.x) > 1 || Math.abs(pos.y - r.y) > 1)) {
        list.push({ id: mid as HomeModuleId, x: pos.x, y: pos.y })
        ov[mid] = { left: pos.x, top: pos.y }
      }
    }
    if (list.length === 0) return
    setOverride((prev) => ({ ...prev, ...ov }))
    persist(list)
  }

  const latestReflow = useRef(reflowFrom)
  latestReflow.current = reflowFrom
  const visibleSignature = visibleIds().join(',')
  // All sibling refs are attached when the parent's layout effect runs. Resolve
  // saved fractions and neighbour-dependent anchors together before first paint.
  useBrowserLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const nodes = HOME_MODULES.flatMap(({ id }) => {
      const node = refs.current[id]
      return node ? [{ id, node }] : []
    })
    const measure = (): HomeMeasurements => {
      const modules: HomeMeasurements['modules'] = {}
      for (const { id, node } of nodes) modules[id] = { w: node.offsetWidth, h: node.offsetHeight }
      return { stage: { w: stage.clientWidth, h: stage.clientHeight }, modules }
    }
    let current = measure()
    setMeasurements(current)
    let stageTimer = 0
    let moduleTimer = 0
    const ro = new ResizeObserver(() => {
      const next = measure()
      const stageResized = next.stage.w !== current.stage.w || next.stage.h !== current.stage.h
      const resized = nodes.find(({ id }) =>
        next.modules[id]?.w !== current.modules[id]?.w || next.modules[id]?.h !== current.modules[id]?.h
      )
      // The observer also delivers every node once upon subscription.
      if (!stageResized && !resized) return
      current = next
      setMeasurements(next)
      window.clearTimeout(moduleTimer)
      if (stageResized) {
        window.clearTimeout(stageTimer)
        stageTimer = window.setTimeout(() => {
          setOverride({})
          setShifts({})
          setLive({})
          const first = nodes[0]
          if (first) stageTimer = window.setTimeout(() => latestReflow.current(first.id), 80)
        }, 160)
      } else if (resized) {
        moduleTimer = window.setTimeout(() => latestReflow.current(resized.id), 40)
      }
    })
    ro.observe(stage)
    for (const { node } of nodes) ro.observe(node)
    return () => {
      ro.disconnect()
      window.clearTimeout(stageTimer)
      window.clearTimeout(moduleTimer)
    }
  }, [visibleSignature])

  // On enable: place the newly-visible module (push others aside, or report full).
  useEffect(() => {
    const sig = visibleIds().join(',')
    const prev = prevVisible.current
    prevVisible.current = sig
    if (!prev) return
    const newly = HOME_MODULES.map((m) => m.id).find(
      (id) => isVisible(id) && !prev.split(',').includes(id)
    )
    if (!newly) return
    const timer = window.setTimeout(() => {
      const el = refs.current[newly]
      if (!el) return
      const { w, h } = stageSize()
      const r = baseRectOf(newly)
      if (!r) return
      const others = visibleIds()
        .filter((o) => o !== newly)
        .map((o) => baseRectOf(o))
        .filter((x): x is Rect => x !== null)
      const { moves, resolved } = pushOut2D(others, r, GAP, { w, h })
      if (!resolved) {
        showToast('主页没有足够空间，暂时无法显示这个模块')
        onModuleUnplaceable(newly)
        return
      }
      const ov: Record<string, { left: number; top: number }> = { [newly]: { left: r.x, top: r.y } }
      for (const [mid, pos] of moves) ov[mid] = { left: pos.x, top: pos.y }
      setOverride((prevOv) => ({ ...prevOv, ...ov }))
      const list: { id: HomeModuleId; x: number; y: number }[] = [{ id: newly, x: r.x, y: r.y }]
      for (const [mid, pos] of moves) list.push({ id: mid as HomeModuleId, x: pos.x, y: pos.y })
      persist(list)
    }, 60)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.homeModules, entry.id, appLinked])

  // Resetting a position can put its default anchor on top of a neighbour.
  // Opening an existing layout only reads its saved positions.
  const previousModules = useRef(entry.homeModules)
  useEffect(() => {
    const previous = previousModules.current
    previousModules.current = entry.homeModules
    const reset = HOME_MODULES.some(({ id }) => {
      const before = previous?.[id]
      const after = entry.homeModules?.[id]
      return (before?.x != null && after?.x == null) || (before?.y != null && after?.y == null)
    })
    if (!reset) return
    const timer = window.setTimeout(() => {
      const ids = visibleIds()
      if (ids.length < 2) return
      const rects = ids.map((id) => baseRectOf(id)).filter((r): r is Rect => r !== null)
      for (const r of rects) {
        const stored = entry.homeModules?.[r.id]
        const atDefault = !stored || stored.x == null || stored.y == null
        if (!atDefault) continue
        const clash = rects.some((o) => o.id !== r.id && rectsOverlap(o, r, 2))
        if (clash) {
          reflowFrom(r.id as HomeModuleId)
          break
        }
      }
    }, 90)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.homeModules, entry.id, appLinked])

  // Drop stale local overrides when the persisted state no longer matches it
  // (e.g. after "重置位置" sets x/y back to null, or after switching apps).
  useEffect(() => {
    setOverride((prev) => {
      let changed = false
      const next = { ...prev }
      for (const id of HOME_MODULES.map((m) => m.id)) {
        const stored = entry.homeModules?.[id]
        if (next[id] && (stored?.x == null || stored?.y == null)) {
          delete next[id]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [entry.homeModules, entry.id])

  const popup = (
    <>
      <div className="dl-pop-speed">
        {checking
          ? (status?.message ?? '正在检查本地游戏文件…')
          : extracting
            ? (status?.message ?? '正在应用更新…')
            : `${Math.floor(progress * 100)}% · ${formatSpeed(speed)}`}
      </div>
      {localStep ? (
        <div className="dl-pop-row">
          <span>{checking ? '本地检查' : '本地安装'}</span>
          <span>{progress ? `${stagePercent}%` : '处理中…'}</span>
        </div>
      ) : (
        <div className="dl-pop-row">
          <span>
            {formatBytes(status?.downloadedBytes ?? 0)} / {formatBytes(status?.totalBytes ?? 0)}
          </span>
          <span>{formatEta(remaining)}</span>
        </div>
      )}
    </>
  )

  const launchLabel = primary.idle && picker?.kind === 'launch'
    ? defaultLaunchMethod(entry)?.name?.trim() || '启动'
    : primary.label
  const circleClick = primary.ring === 'update' ? onUpdateToggle
    : primary.ring === 'pre' ? onPreDownloadToggle : undefined
  const methodPickerEnabled = primary.idle && entry.launchMethods.length >= 2
  const linkedPickerEnabled = appLinked.length >= 2

  const drawerOptions: DrawerOption[] =
    picker?.kind === 'launch'
      ? entry.launchMethods
          .filter((m) => m.id !== entry.defaultLaunchMethodId)
          .map((m) => ({ id: m.id, label: m.name }))
      : appLinked.filter((l) => l.id !== defaultLinkedId).map((l) => ({ id: l.id, label: l.name }))

  const boundsRect =
    stageRef.current?.getBoundingClientRect() ??
    new DOMRect(0, 0, window.innerWidth, window.innerHeight)

  const openPicker = (kind: 'launch' | 'linked', anchor: DOMRect, pointerId?: number): void => {
    setPickerClosing(false)
    setPicker({ kind, anchor, pointerId })
    setPickHighlight('default')
  }

  const closePicker = (): void => {
    if (!picker || pickerClosing) return
    setPickerClosing(true)
    window.setTimeout(() => {
      setPicker(null)
      setPickerClosing(false)
    }, 180)
  }

  const pickChoice = (id: string): void => {
    if (!picker || pickerClosing) return
    if (picker?.kind === 'launch') {
      onLaunch(id === 'default' ? undefined : id)
    } else if (id === 'default') {
      // Origin is the linked button itself (the drawer's anchor), not the window.
      if (defaultLinkedId) onLaunchLinked(defaultLinkedId, linkedBtnRef.current)
    } else {
      onLaunchLinked(id, linkedBtnRef.current)
    }
    closePicker()
  }

  const launchButtonClick = (): void => {
    if (picker?.kind === 'launch') {
      pickChoice('default')
      return
    }
    if (primary.action === 'launch') onLaunch()
    else if (primary.action === 'stop') onStop()
    else if (primary.action === 'update') onUpdateToggle()
  }

  const launchControl = (
    <DownloadButton
      label={<ScrollText text={launchLabel} maxWidth={150} />}
      tone={primary.action === 'stop' || primary.action === 'update' ? primary.action : 'plain'}
      progress={primary.progress}
      paused={paused}
      ringTone={primary.ring ?? 'pre'}
      idleIcon={preAvailable ? <Icon name="update" size={16} /> : undefined}
      selected={picker?.kind === 'launch' && pickHighlight === 'default'}
      onButtonClick={launchButtonClick}
      onCircleClick={circleClick}
      popup={popup}
      boundsRef={stageRef}
      onLongPress={
        methodPickerEnabled && !picker
          ? (rect, pointerId) => openPicker('launch', rect, pointerId)
          : undefined
      }
    />
  )

  /**
   * Independent progress/update control for Identity V. It is a sibling of the
   * launch button (never nested inside it), and both pointer and click events
   * are stopped here so toggling the update can never start/stop the game.
   */
  const idvUpdateControl = independent ? (
    <button
      className="linked-launch-pill glass"
      aria-label={independent.label}
      title={independent.label}
      disabled={independent.disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        if (!independent.disabled) onUpdateToggle(independent.installer)
      }}
    >
      {independent.updating && !independent.disabled
        ? <Ring value={progress} size={18} stroke={2.5} />
        : <Icon name="update" size={16} />}
      <ScrollText text={independent.label} maxWidth={160} />
    </button>
  ) : null

  const onLinkedLongPress = (rect: DOMRect, pointerId?: number): void => {
    if (linkedPickerEnabled && !picker) openPicker('linked', rect, pointerId)
  }
  const linkedLongPress = useLongPress(onLinkedLongPress)
  const linkedClick = (el?: HTMLElement): void => {
    if (linkedLongPress.consumeClick()) return
    if (picker?.kind === 'linked') {
      pickChoice('default')
      return
    }
    if (!defaultLinkedId) return
    if (linkedRunning) onStopLinked(defaultLinkedId)
    else onLaunchLinked(defaultLinkedId, el)
  }

  return (
    <div className="home" ref={stageRef}>
      <HomeExtensionModules />
      {wallpaper.visible && (
        <HomeModule
          moduleId="wallpaper"
          state={wallpaper}
          measurements={measurements}
          anchor={anchors.wallpaper}
          live={live.wallpaper ?? null}
          shift={shifts.wallpaper ?? null}
          dragging={dragId === 'wallpaper'}
          override={override.wallpaper ?? null}
          register={register}
          onDrag={onDragModule}
          onDrop={onDropModule}
          onCancel={onCancelModule}
        >
          <div className="wallpaper-switch">
            <button
              className="wp-btn glass"
              title="上一张壁纸"
              aria-label="上一张壁纸"
              onClick={() => onWallpaperStep(-1)}
              disabled={entry.wallpapers.length === 0}
            >
              <Icon name="chevronLeft" size={20} />
            </button>
            <button
              className="wp-btn glass"
              title="下一张壁纸"
              aria-label="下一张壁纸"
              onClick={() => onWallpaperStep(1)}
              disabled={entry.wallpapers.length === 0}
            >
              <Icon name="chevronRight" size={20} />
            </button>
          </div>
        </HomeModule>
      )}

      {info.visible && (
        <HomeModule
          moduleId="info"
          state={info}
          measurements={measurements}
          anchor={anchors.info}
          live={live.info ?? null}
          shift={shifts.info ?? null}
          dragging={dragId === 'info'}
          override={override.info ?? null}
          register={register}
          onDrag={onDragModule}
          onDrop={onDropModule}
          onCancel={onCancelModule}
        >
          <div className="home-info glass">
            <div className="hi-heading">
              <div className="hi-title">{entry.name}</div>
              <span className={`hi-state${running ? ' live' : ''}`}>
                {starting ? '正在启动…' : running ? '运行中' : '未运行'}
              </span>
            </div>
            <div className="hi-sub">
              <span>{entry.moduleLabel?.trim() || addon?.name || '普通应用'}</span>
              {dynamic && updateInfo?.currentVersion && (
                <span className="hi-version">版本 {updateInfo.currentVersion}</span>
              )}
            </div>
            {dynamic && (
              <HomeInsight key={entry.id} entry={entry} info={updateInfo} visible={windowVisible}
                daily={!!daily} onShowStats={playtime.visible && !running ? onShowStats : undefined} />
            )}
            {(!dynamic || !playtime.visible || running) && (
              <button className="hi-stats" onClick={onShowStats}>
                <Icon name="clock" size={16} />
                <span>总时长</span>
                <strong>{formatTotal(totalSec)}</strong>
                <Icon name="chevronRight" size={16} />
              </button>
            )}
          </div>
        </HomeModule>
      )}

      {playtime.visible && (
        <HomeModule
          moduleId="playtime"
          state={playtime}
          measurements={measurements}
          anchor={anchors.playtime}
          live={live.playtime ?? null}
          shift={shifts.playtime ?? null}
          dragging={dragId === 'playtime'}
          override={override.playtime ?? null}
          register={register}
          onDrag={onDragModule}
          onDrop={onDropModule}
          onCancel={onCancelModule}
        >
          <button className="playtime-pill glass" title={running ? '本次运行 · 查看使用时长' : '总时长 · 查看使用时长'}
            aria-label={(running ? '本次运行 ' + formatDuration(elapsed) : '总时长 ' + formatTotal(totalSec)) + '，查看使用时长'}
            onClick={onShowStats}>
            <Icon name="clock" size={16} />
            <span>{running ? formatDuration(elapsed) : formatTotal(totalSec)}</span>
          </button>
        </HomeModule>
      )}

      {linked.visible && appLinked.length > 0 && (
        <HomeModule
          moduleId="linkedLaunch"
          state={linked}
          measurements={measurements}
          anchor={anchors.linkedLaunch}
          live={live.linkedLaunch ?? null}
          shift={shifts.linkedLaunch ?? null}
          dragging={dragId === 'linkedLaunch'}
          dragEnabled={!picker}
          raised={picker?.kind === 'linked'}
          override={override.linkedLaunch ?? null}
          register={register}
          onDrag={onDragModule}
          onDrop={onDropModule}
          onCancel={onCancelModule}
        >
          <button
            ref={linkedBtnRef}
            className={`linked-launch-pill glass${linkedRunning ? ' running' : ''}${picker?.kind === 'linked' ? ' picker-open' : ''}${picker?.kind === 'linked' && pickHighlight === 'default' ? ' selected' : ''}`}
            title={
              defaultLinked
                ? linkedRunning
                  ? `停止「${defaultLinked.name}」`
                  : `启动「${defaultLinked.name}」`
                : '关联启动'
            }
            onPointerDown={linkedLongPress.onPointerDown}
            aria-keyshortcuts={linkedPickerEnabled ? 'Alt+ArrowDown' : undefined}
            onKeyDown={(event) => {
              if (event.altKey && event.key === 'ArrowDown' && linkedPickerEnabled) {
                event.preventDefault()
                onLinkedLongPress(event.currentTarget.getBoundingClientRect())
              }
            }}
            onClick={(e) => linkedClick(e.currentTarget)}
          >
            <Icon name="link" size={16} />
            <ScrollText text={linkedLabel} maxWidth={96} />
          </button>
        </HomeModule>
      )}

      {launch.visible && (
        <HomeModule
          moduleId="launch"
          state={launch}
          measurements={measurements}
          anchor={anchors.launch}
          live={live.launch ?? null}
          shift={shifts.launch ?? null}
          dragging={dragId === 'launch'}
          dragEnabled={!picker}
          raised={picker?.kind === 'launch'}
          override={override.launch ?? null}
          register={register}
          onDrag={onDragModule}
          onDrop={onDropModule}
          onCancel={onCancelModule}
        >
          {idvUpdateControl ? (
            <span className="module-controls">
              {idvUpdateControl}
              {launchControl}
            </span>
          ) : launchControl}
        </HomeModule>
      )}

      {picker && drawerOptions.length > 0 && (
        <LaunchDrawer
          anchor={picker.anchor}
          pointerId={picker.pointerId}
          bounds={boundsRect}
          radius={Math.round(picker.anchor.height / 2)}
          label={picker.kind === 'launch' ? '选择启动方式' : '选择关联启动'}
          options={drawerOptions}
          onHighlight={setPickHighlight}
          onPick={pickChoice}
          onClose={closePicker}
          closing={pickerClosing}
        />
      )}
    </div>
  )
}
