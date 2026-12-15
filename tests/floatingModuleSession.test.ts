import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { allowModuleResource, floatingModuleSession, themeAssetRequest } from '../src/main/services/floatingModuleSession'

const doubles = vi.hoisted(() => ({ fromPartition: vi.fn(), artwork: vi.fn() }))
vi.mock('electron', () => ({ app: { isPackaged: true }, session: { fromPartition: doubles.fromPartition } }))
vi.mock('../src/main/services/themeRegistry', () => ({ serveThemeAsset: doubles.artwork }))
afterEach(() => vi.clearAllMocks())

it('serves shared theme artwork and keeps host media out of the floating session', async () => {
  doubles.artwork.mockResolvedValue(new Response('fixture'))
  const asset = await themeAssetRequest(new URL('kevin-media://theme-asset/creator.tide/assets/star.svg?rev=3'))
  expect(await asset.text()).toBe('fixture')
  expect(doubles.artwork).toHaveBeenCalledWith('creator.tide', 'assets/star.svg')
  for (const host of ['icon', 'bg', 'file', 'wallpaper-model']) {
    expect((await themeAssetRequest(new URL('kevin-media://' + host + '/fixture'))).status).toBe(404)
  }
  expect((await themeAssetRequest(new URL('kevin-media://theme-asset/%/fixture'))).status).toBe(400)
  expect(doubles.artwork).toHaveBeenCalledTimes(1)
})

it('allows the installed renderer and the configured dev origin, keeping sibling files and other origins private', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kl-module-resources-'))
  try {
    const renderer = join(dir, 'renderer')
    const script = join(renderer, 'assets', 'view.js')
    const sibling = join(dir, 'fixture.json')
    await mkdir(join(renderer, 'assets'), { recursive: true })
    await writeFile(script, '')
    await writeFile(sibling, '{}')
    expect(await allowModuleResource(pathToFileURL(script).href, renderer)).toBe(true)
    expect(await allowModuleResource(pathToFileURL(sibling).href, renderer)).toBe(false)
    const dev = new URL('http://localhost:5173/')
    expect(await allowModuleResource('ws://localhost:5173/', renderer, dev)).toBe(true)
    expect(await allowModuleResource('http://localhost:5173/app.js', renderer)).toBe(false)
    expect(await allowModuleResource('https://fixture.invalid/asset', renderer, dev)).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('opens a private memory partition per module and installs its handlers only once', () => {
  const makeSession = () => ({ protocol: { handle: vi.fn() }, webRequest: { onBeforeRequest: vi.fn() },
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() })
  const partitions = new Map<string, ReturnType<typeof makeSession>>()
  doubles.fromPartition.mockImplementation((name: string) => {
    if (!partitions.has(name)) partitions.set(name, makeSession())
    return partitions.get(name)
  })
  const first = floatingModuleSession('creator.tide', 'journal')
  expect(floatingModuleSession('creator.tide', 'journal')).toBe(first)
  expect(floatingModuleSession('creator.tide', 'timer')).not.toBe(first)
  expect([...partitions.keys()].every(name => !name.startsWith('persist:'))).toBe(true)
  expect(first.protocol.handle).toHaveBeenCalledTimes(1)
  expect(first.webRequest.onBeforeRequest).toHaveBeenCalledTimes(1)
  const handlers = [...partitions.values()][0]
  expect(handlers.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false)
  const reply = vi.fn()
  handlers.setPermissionRequestHandler.mock.calls[0][0](null, 'notifications', reply)
  expect(reply).toHaveBeenCalledWith(false)
})
