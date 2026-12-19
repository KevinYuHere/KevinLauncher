import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizeReleaseUpgradePolicy } from '../src/shared/specialTheme'
import { selectReleasePolicy } from '../scripts/build-update-payload.mjs'

const root = process.cwd()
const STABLE_INTRO_BODY = [
  '开放扩展包能力（开发者可制作主题、模块、页面和随应用配置的设置，用户可在扩展管理导入）',
  '景深壁纸（图片智能双层、视频单层，抠图与背景补全在本机离线完成）',
  '数据骇客主题（码雨氛围、点击、启动和 HUD 皮肤，启动向下、切页向右）'
].join('\n')

const temps: string[] = []
async function temp(): Promise<string> {
  const path = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-release-policy-')))
  temps.push(path)
  return path
}

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value, null, 2))
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map(path => fs.rm(path, { recursive: true, force: true })))
})

it.each([
  ['3.1.4', '3.1.4-beta.3'],
  ['3.1.5', '3.1.5-beta.5']
])('marks %s itself critical without a new intro, theme change or Beta policy', async (version, beta) => {
  const selected = await selectReleasePolicy(root, version)
  expect(selected).toMatchObject({ kind: 'exact', critical: true })
  expect(selected?.policy).toEqual({ version, critical: true })
  expect(normalizeReleaseUpgradePolicy(selected?.policy)).toBeNull()
  expect(await selectReleasePolicy(root, beta)).toBeNull()
})

it('marks 3.1.6 critical and carries the same one-time annual invitation as the preview builds', async () => {
  const selected = await selectReleasePolicy(root, '3.1.6')
  const preview = await selectReleasePolicy(root, '3.1.6-beta.6')
  expect(selected).toMatchObject({ kind: 'exact', critical: true, policy: { version: '3.1.6', critical: true } })
  const policy = normalizeReleaseUpgradePolicy(selected?.policy)
  const intro = normalizeReleaseUpgradePolicy(preview?.policy)?.intro
  expect(intro?.action).toBe('annualReport')
  expect(policy?.theme).toBeNull()
  expect(policy?.intro).toEqual({ ...intro, alsoShownIn: [...(intro?.alsoShownIn ?? []), '3.1.6-beta.6'] })
  expect(await selectReleasePolicy(root, '3.1.6-beta.1')).toBeNull()
})

describe('stable 3.1.0 release policy', () => {
  it('selects the real exact-version policy and marks the release critical', async () => {
    const selected = await selectReleasePolicy(root, '3.1.0')
    expect(selected).toMatchObject({
      kind: 'exact',
      label: 'resources/release-policies/3.1.0.json',
      critical: true,
      policy: { version: '3.1.0', critical: true }
    })
    expect(selected!.source).toBe(join(root, 'resources/release-policies/3.1.0.json'))

    const normalized = normalizeReleaseUpgradePolicy(selected!.policy)
    expect(normalized).toEqual({
      version: '3.1.0',
      theme: null,
      intro: {
        title: '3.1.0 新功能',
        body: STABLE_INTRO_BODY,
        features: [],
        buttonLabel: null
      }
    })
    expect(normalized!.intro!.body!.split('\n')).toHaveLength(3)
  })

  it('does not give the stable introduction or critical marker to a later version', async () => {
    const project = await temp()
    await write(join(project, 'resources/release-policies/3.1.0.json'), {
      version: '3.1.0',
      critical: true,
      intro: { title: '3.1.0 新功能', body: STABLE_INTRO_BODY }
    })
    expect(await selectReleasePolicy(project, '3.1.1')).toBeNull()

    await write(join(project, 'resources/release-policies/3.1.1.json'), {
      version: '3.1.1',
      intro: { title: '3.1.1 新功能', body: '后续版本没有重要更新标记。' }
    })
    expect(await selectReleasePolicy(project, '3.1.1')).toMatchObject({
      kind: 'exact',
      critical: false,
      policy: { version: '3.1.1' }
    })
  })

  it('keeps the existing Beta policy and never inherits the stable one', async () => {
    const beta = await selectReleasePolicy(root, '3.0.0-beta.13')
    expect(beta).toMatchObject({
      kind: 'exact',
      critical: false,
      policy: {
        version: '3.0.0-beta.13',
        intro: {
          title: '新版本功能介绍',
          body: '全新功能「KEVIN HUD」现已上线！请前往模块管理体验！'
        }
      }
    })
    expect(await selectReleasePolicy(root, '3.1.0-beta.13')).toBeNull()
  })

  it('falls back to an exact-version legacy policy but rejects a stale one', async () => {
    const project = await temp()
    await write(join(project, 'theme-policy.json'), {
      version: '3.1.0',
      critical: true,
      intro: { title: '旧版回退', body: '仅精确版本生效。' }
    })
    expect(await selectReleasePolicy(project, '3.1.0')).toMatchObject({
      kind: 'legacy',
      label: 'theme-policy.json',
      critical: true
    })
    await expect(selectReleasePolicy(project, '3.1.1')).rejects.toThrow(
      'theme-policy.json 属于 3.1.0，本次发布是 3.1.1'
    )
  })

  it('prefers the exact-version file over an exact-version legacy fallback', async () => {
    const project = await temp()
    await write(join(project, 'resources/release-policies/3.1.0.json'), {
      version: '3.1.0',
      critical: false,
      intro: { title: '版本策略', body: '版本目录优先。' }
    })
    await write(join(project, 'theme-policy.json'), {
      version: '3.1.0',
      critical: true,
      intro: { title: '旧策略', body: '不应被选中。' }
    })
    expect(await selectReleasePolicy(project, '3.1.0')).toMatchObject({
      kind: 'exact',
      critical: false,
      policy: { intro: { title: '版本策略' } }
    })
  })

  it('rejects a versioned policy whose version does not match the build', async () => {
    const project = await temp()
    await write(join(project, 'resources/release-policies/3.1.0.json'), {
      version: '3.1.1',
      critical: true
    })
    await expect(selectReleasePolicy(project, '3.1.0')).rejects.toThrow(
      'resources/release-policies/3.1.0.json 属于 3.1.1，本次发布是 3.1.0'
    )
  })
})
