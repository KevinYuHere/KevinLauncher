import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { UpgradeMigrationState } from '../src/shared/upgradeMigration'
import UpgradeLoading, {
  buildView,
  wallpaperLabel
} from '../src/renderer/src/components/UpgradeLoading'

function state(patch: Partial<UpgradeMigrationState> = {}): UpgradeMigrationState {
  return {
    active: true,
    phase: 'running',
    target: '3.1.0-beta.4',
    from: '3.1.0-beta.3',
    total: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    pending: 0,
    percent: 0,
    current: null,
    message: '正在准备升级…',
    errors: [],
    fatalError: null,
    canRetry: false,
    canFinish: false,
    updatedAt: null,
    operations: [],
    ...patch
  }
}

describe('UpgradeLoading labels', () => {
  it('names the task batch once and never presents the ledger source as the installed build', () => {
    const view = buildView(state(), '', '')
    expect(view.title).toBe('完成更新任务')
    expect(view.target).toBe('3.1.0-beta.4')
    expect(view.progressText).toBe('')
    expect(view.progressValueText).toBe('正在准备')

    const html = renderToStaticMarkup(createElement(UpgradeLoading, {
      initial: state(),
      onDone: () => {}
    }))
    expect(html.match(/3\.1\.0-beta\.4/g)).toHaveLength(1)
    expect(html).toContain('3.1.0-beta.4 版任务')
    expect(html).not.toContain('正在升级到')
    expect(html).not.toContain('从 3.1.0-beta.3 升级')
    expect(html).not.toContain('KevinLauncher 一次性升级')
    expect(html).not.toContain('0 / 0')
    expect(html).toContain('aria-label="启动器升级"')
    expect(html).toContain('class="welcome glass task-workspace upgrade-loading"')
  })

  it('keeps step counts when the queue has operations', () => {
    const view = buildView(state({
      operations: [
        { id: 'appearance', phase: 'done', attempts: 1, message: '' },
        { id: 'wallpapers', phase: 'pending', attempts: 0, message: '' }
      ]
    }), '', '')
    expect(view.progressText).toBe('步骤 1 / 2 项')
    expect(view.progressValueText).toBe('步骤 1 / 2 项')
  })

  it('hides generated wallpaper ids, including ones saved with an extension', () => {
    expect(wallpaperLabel('0ea96939-951a-45be-bdb0-506a04905d76.jpg')).toBe('当前壁纸')
    expect(wallpaperLabel('0EA96939-951A-45BE-BDB0-506A04905D76.PNG')).toBe('当前壁纸')
    expect(wallpaperLabel('0ea96939-951a-45be-bdb0-506a04905d76')).toBe('当前壁纸')
    expect(wallpaperLabel('0123456789abcdef.webp')).toBe('当前壁纸')
  })

  it('keeps meaningful wallpaper names, suffixes and dots intact', () => {
    expect(wallpaperLabel('sunset.jpg')).toBe('sunset.jpg')
    expect(wallpaperLabel('  my.wallpaper.01.png  ')).toBe('my.wallpaper.01.png')
    expect(wallpaperLabel('夜之城 4K.webp')).toBe('夜之城 4K.webp')
  })
})
