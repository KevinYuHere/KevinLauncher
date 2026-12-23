import { lifecycle } from './fixtures/rendererHooks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeKevinHudConfig, type KevinHudFrame } from '../src/shared/kevinHud'
import { useHudFrame, type KevinHudFrameBridge } from '../src/renderer/src/components/useHudFrame'
import { useHudDraft } from '../src/renderer/src/components/useHudDraft'
import { patchHudDraft } from '../src/renderer/src/components/kevinHudSettingsModel'
import { enqueueHudSurfaceCall } from '../src/renderer/src/hudEditSession'

const config = normalizeKevinHudConfig({ enabled: true, width: 480 })
const frame: KevinHudFrame = {
  config, phase: 'announce', appName: 'A', iconUrl: null, fontFamily: null, appGlass: null, values: {}
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('HUD frame subscription', () => {
  it('subscribes before asking for a snapshot and keeps a newer push', async () => {
    const host = lifecycle.mount()
    const off = vi.fn()
    const first = Promise.withResolvers<KevinHudFrame>()
    let send!: (value: KevinHudFrame) => void
    const bridge: KevinHudFrameBridge = {
      onFrame(listener) { send = listener; return off },
      ready: vi.fn(() => first.promise)
    }
    const render = () => host.render(() => useHudFrame({ bridge, readyToken: 'session' }))
    expect(render().frame).toBeNull()
    const monitor = { ...frame, phase: 'monitor' as const }
    send(monitor)
    first.resolve(frame)
    await settle()
    expect(bridge.ready).toHaveBeenCalledWith({ token: 'session' })
    expect(render().frame).toBe(monitor)
    host.unmount()
    expect(off).toHaveBeenCalledOnce()
  })

  it('drops late responses after a bridge replacement and treats explicit null as controlled', async () => {
    const host = lifecycle.mount()
    const first = Promise.withResolvers<KevinHudFrame>()
    const off = vi.fn()
    const a = { onFrame: () => off, ready: () => first.promise }
    const b = { onFrame: vi.fn(() => off), ready: async () => ({ ...frame, appName: 'B' }) }
    host.render(() => useHudFrame({ bridge: a }))
    const render = () => host.render(() => useHudFrame({ bridge: b }))
    render()
    await settle()
    first.resolve(frame)
    await settle()
    expect(render().frame?.appName).toBe('B')
    expect(host.render(() => useHudFrame({ bridge: b, frame: null })).frame).toBeNull()
    expect(b.onFrame).toHaveBeenCalledOnce()
    expect(off).toHaveBeenCalledTimes(2)
    host.unmount()
  })
})

describe('HUD editing sessions', () => {
  function editor() {
    const host = lifecycle.mount()
    const listApps = vi.fn()
    vi.stubGlobal('window', { setTimeout, clearTimeout, api: { listApps } })
    const props = {
      config, appName: 'A',
      onSave: vi.fn(async () => undefined),
      onUpdateLive: vi.fn(async () => undefined),
      onPreview: vi.fn(async () => undefined),
      onDismissPreview: vi.fn(async () => undefined)
    }
    const render = (appId: string, open = true) =>
      host.render(() => useHudDraft({ ...props, appId }, open))
    return { ...props, render, unmount: host.unmount, listApps }
  }

  it('keeps native fields at the top level and routes only visual edits to the chosen skin', () => {
    const patch = { enabled: false, width: 620, metrics: [] }
    expect(patchHudDraft(config, patch, 'test.demo', false)).toEqual({ ...config, ...patch })
    const skinned = patchHudDraft(config, patch, 'test.demo', true)
    expect(skinned).toMatchObject({ enabled: false, metrics: [], width: config.width })
    expect(skinned.skinSettings?.['test.demo'].settings?.width).toBe(620)
    expect(config.skinSettings).toBeUndefined()
  })

  it('delivers only the latest draft after preview opens and closes it once on collapse', async () => {
    vi.useFakeTimers()
    const { render, unmount, onPreview, onSave, onUpdateLive, onDismissPreview } = editor()
    const pending = Promise.withResolvers<undefined>()
    onPreview.mockReturnValueOnce(pending.promise)
    const state = render('opening')
    const opening = state.startPreview()
    state.persistDraft({ ...config, width: 500 })
    state.persistDraft({ ...config, width: 520 })
    await vi.advanceTimersByTimeAsync(100)
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(onUpdateLive).not.toHaveBeenCalled()
    pending.resolve(undefined)
    await opening
    await vi.advanceTimersByTimeAsync(100)
    expect(onUpdateLive).toHaveBeenCalledOnce()
    expect(onUpdateLive).toHaveBeenCalledWith('opening', expect.objectContaining({ width: 520 }))
    expect(render('opening').previewOn).toBe(true)
    render('opening', false)
    expect(render('opening', false).previewOn).toBe(false)
    unmount()
    await enqueueHudSurfaceCall(async () => undefined)
    expect(onDismissPreview).toHaveBeenCalledOnce()
  })

  it('flushes the old app before handing over and ignores stale save and list results', async () => {
    const { render, unmount, listApps, onSave, onUpdateLive } = editor()
    const pendingSave = Promise.withResolvers<undefined>()
    const pendingList = Promise.withResolvers<unknown[]>()
    onSave.mockReturnValueOnce(pendingSave.promise)
    listApps.mockReturnValueOnce(pendingList.promise)
    const a = render('source')
    a.copy.toggle()
    a.persistDraft({ ...config, width: 580 })
    render('destination')
    pendingSave.reject(new Error('old app'))
    pendingList.resolve([{ id: 'third', name: 'C' }])
    await settle()
    expect(onUpdateLive).toHaveBeenCalledWith('source', expect.objectContaining({ width: 580 }))
    expect(render('destination')).toMatchObject({
      saveState: 'idle', saveError: '', savedDraft: config,
      copy: { state: { open: false, sources: null, loading: false } }
    })
    unmount()
  })

  it('copies through the normal save queue and keeps the last revision when the copy fails late', async () => {
    const { render, unmount, listApps, onSave } = editor()
    const pending = Promise.withResolvers<undefined>()
    onSave.mockReturnValueOnce(pending.promise)
    listApps.mockResolvedValue([{ id: 'preset', name: '应用', kevinHud: { ...config, width: 540 } }])
    render('copy').copy.toggle()
    await settle()
    expect(render('copy').copy.apply()?.width).toBe(540)
    render('copy').persistDraft({ ...config, width: 610 })
    pending.reject(new Error('old revision'))
    await settle()
    expect(render('copy')).toMatchObject({ saveState: 'saved', saveError: '', savedDraft: { width: 610 } })
    expect(onSave).toHaveBeenCalledTimes(2)
    unmount()
    await enqueueHudSurfaceCall(async () => undefined)
  })
})
