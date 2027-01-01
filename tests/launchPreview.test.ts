import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { effectWorks } from '@shared/classicAppearance'
import { EMPTY_THEME_CHOICE, type ThemePack, type ThemeRegistrySnapshot } from '@shared/themePack'
import { LaunchPreviewController } from '../src/renderer/src/launchPreview'

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const pending = () => new Promise<never>(() => {})

describe('in-place launch effect preview', () => {
  it('plays only the visual run and never exposes launch-side follow-up work', async () => {
    const controller = new LaunchPreviewController()
    const prepareHud = vi.fn()
    const cancel = vi.fn()
    const play = vi.fn(() => ({ done: pending(), cancel, prepareHud }))
    expect(await controller.start('test.pack', null, play)).toBe('started')
    expect(play).toHaveBeenCalledWith('test.pack', null)
    // The preview owns no launch state: no HUD preparation/absor.
    expect(prepareHud).not.toHaveBeenCalled()
    expect(controller.current).toEqual({ phase: 'playing', effect: 'test.pack' })
    controller.cancel()
    expect(cancel).toHaveBeenCalledOnce()
    expect(controller.current).toEqual({ phase: 'idle', effect: '' })
  })

  it('lets a newer preview preempt a slow request and cancels the stale run', async () => {
    const controller = new LaunchPreviewController()
    const first = deferred<{ done: Promise<never>; cancel: () => void }>()
    const secondCancel = vi.fn()
    const staleCancel = vi.fn()
    const play = vi.fn((effect: string) => {
      if (effect === 'old') return first.promise
      return Promise.resolve({ done: pending(), cancel: secondCancel })
    })
    const oldRequest = controller.start('old', null, play)
    const newRequest = controller.start('new', null, play)
    expect(await newRequest).toBe('started')
    expect(controller.current).toEqual({ phase: 'playing', effect: 'new' })
    first.resolve({ done: pending(), cancel: staleCancel })
    expect(await oldRequest).toBe('stale')
    expect(staleCancel).toHaveBeenCalledOnce()
    // The stale run must not replace the newer preview.
    expect(controller.current).toEqual({ phase: 'playing', effect: 'new' })
    controller.cancel()
    expect(secondCancel).toHaveBeenCalledOnce()
  })

  it('reports unavailable and none without invoking a renderer', async () => {
    const controller = new LaunchPreviewController()
    const play = vi.fn(() => null)
    expect(await controller.start('none', null, play)).toBe('failed')
    expect(play).not.toHaveBeenCalled()
    expect(await controller.start('missing.pack', null, play)).toBe('failed')
    expect(controller.current).toEqual({ phase: 'idle', effect: '' })
  })

  it('finishes back to idle when the visual run settles', async () => {
    const controller = new LaunchPreviewController()
    const done = deferred<void>()
    expect(await controller.start('shockwave', null, () => ({ done: done.promise }))).toBe('started')
    expect(controller.current.phase).toBe('playing')
    done.resolve()
    await done.promise
    await Promise.resolve()
    expect(controller.current).toEqual({ phase: 'idle', effect: '' })
  })

  it('offers native built-ins and extension contributions through the same selector', () => {
    const pack = {
      manifest: { id: 'test.preview', name: '预览扩展', works: ['launchTransition'], capabilities: ['effects'] },
      launchTransition: { sweepMs: 800 }
    } as unknown as ThemePack
    const state: ThemeRegistrySnapshot = {
      packs: [pack],
      choice: { ...EMPTY_THEME_CHOICE },
      safe: false,
      warnings: []
    }
    expect(effectWorks('launchTransition', state).map(work => work.id)).toEqual(
      expect.arrayContaining(['none', 'shockwave', 'melt', 'glitch', 'test.preview'])
    )
  })

  it('wires the preview action next to the launch selector and names the current option', () => {
    const view = readFileSync('src/renderer/src/components/AppearanceView.tsx', 'utf8')
    const hook = readFileSync('src/renderer/src/useLaunchPreview.ts', 'utf8')
    expect(view).toContain('useLaunchPreview({')
    expect(view).toContain('effect: launchValue')
    expect(view).toContain('launchPreview.preview(work)')
    expect(view).toContain('ref={launchPreview.buttonRef}')
    expect(view).toContain('正在预览启动特效：')
    expect(view).toContain('预览启动特效：')
    expect(view).toContain('data-preview-effect={launchValue}')
    // A click defaults to the current selector value; none/reduced motion cancels.
    expect(hook).toContain('next = latest.current.effect')
    expect(hook).toContain('controller.cancel()')
  })
})
