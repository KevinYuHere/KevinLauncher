import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bindCopy } from '../assets/copy.mjs'
import { checkCreatorManifest } from '../assets/manifest-preflight.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const site = join(root, '_site')
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const downloads = join(site, 'assets', 'downloads')

test('repeated clipboard actions restart feedback and restore the original button label', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const button = { textContent: '复制代码' }
  const written = []
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    async writeText(text) {
      if (written.length) throw new Error('denied')
      written.push(text)
    }
  } })
  t.after(() => {
    if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
    else delete navigator.clipboard
  })
  bindCopy(button, 'sample')
  await button.onclick()
  assert.deepEqual(written, ['sample'])
  assert.equal(button.textContent, '已复制')
  t.mock.timers.tick(1000)
  await button.onclick()
  t.mock.timers.tick(600)
  assert.equal(button.textContent, '请手动选中复制')
  assert.equal(button.disabled, false)
  t.mock.timers.tick(1000)
  assert.equal(button.textContent, '复制代码')
})

test('page navigation, fragments and assets resolve under the GitHub Pages project path', async () => {
  const base = new URL('https://example.test/KevinLauncher/')
  const files = (await readdir(site, { recursive: true })).filter(file => file.endsWith('.html'))
  const docs = await json(join(site, 'data', 'docs.json'))
  const cache = new Map()
  const read = path => {
    if (!cache.has(path)) cache.set(path, readFile(path, 'utf8'))
    return cache.get(path)
  }
  for (const file of files) {
    const html = await read(join(site, file))
    const page = new URL(file.replaceAll('\\', '/').replace(/index\.html$/, ''), base)
    for (const [, href] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
      const url = new URL(href, page)
      if (url.origin !== base.origin) continue
      assert.ok(url.pathname.startsWith(base.pathname), file + ': ' + href)
      const path = join(site, decodeURIComponent(url.pathname.slice(base.pathname.length)), url.pathname.endsWith('/') ? 'index.html' : '')
      assert.ok((await stat(path)).isFile(), file + ': ' + href)
      if (url.hash) assert.ok((await read(path)).includes('id="' + url.hash.slice(1) + '"'), file + ': ' + href)
      if (url.searchParams.has('doc')) assert.ok(docs.some(doc => doc.slug === url.searchParams.get('doc')), href)
    }
  }
})

test('creator preflight accepts the downloadable examples and enforces manifest conditions', async () => {
  const schema = await json(join(downloads, 'manifest.schema.json'))
  const examples = join(downloads, 'examples')
  for (const entry of await readdir(examples, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const manifest = await json(join(examples, entry.name, 'manifest.json'))
      assert.deepEqual(checkCreatorManifest(manifest, schema), [], entry.name)
    }
  }
  const timer = await json(join(examples, 'creators.timer', 'manifest.json'))
  assert.match(checkCreatorManifest({ ...timer, works: ['theme', 'theme'] }, schema).join(), /重复/)
  assert.match(checkCreatorManifest({ ...timer, hostModule: 'kevinHud' }, schema).join(), /official.kevinhud/)
  const hud = await json(join(downloads, 'official.kevinhud', 'manifest.json'))
  assert.match(checkCreatorManifest({ ...hud, capabilities: [] }, schema).join(), /modules/)
  for (const id of ['official.classics', 'creators.signal-deck']) {
    assert.match(checkCreatorManifest({ ...timer, id }, schema).join(), /内置扩展保留/)
  }
})

test('published guides link to their authoring files, working downloads and other guides', async () => {
  const docs = await json(join(site, 'data', 'docs.json'))
  const slugs = new Set(docs.map(doc => doc.slug))
  assert.equal(slugs.size, docs.length)
  for (const { slug, group, body, source } of docs) {
    assert.ok((await stat(join(root, source))).isFile(), source)
    if (group === 'creator' && /^\d+-sdk$/.test(slug)) assert.ok(source.startsWith('theme-sdk/docs/'), source)
    for (const block of body.matchAll(/^```json\s*\n([\s\S]*?)^```/gm)) {
      assert.doesNotThrow(() => JSON.parse(block[1]), slug)
    }
    const prose = body.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '')
    for (const [, href] of prose.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g)) {
      if (/^https?:\/\/|^#/.test(href)) continue
      if (href.startsWith('../assets/') || href.startsWith('./assets/') || href.startsWith('assets/')) {
        assert.ok((await stat(join(site, href.slice(href.indexOf('assets/'))))).isFile(), slug + ': ' + href)
      } else {
        const guide = /^\.\/([\w.-]+)\.md(?:#[\w%-]+)?$/.exec(href)?.[1]
        assert.ok(slugs.has(guide), slug + ': ' + href)
      }
    }
  }
})

test('recipe snippets come from the file linked beside them', async () => {
  const recipes = await json(join(site, 'data', 'recipes.json'))
  assert.ok(recipes.length > 0)
  for (const item of recipes) {
    const source = await json(resolve(downloads, item.path))
    const original = item.group === '界面元素' ? source.targets[item.id]
      : item.group === '可调参数' ? source.parameters.find(p => p.scope + '/' + p.id === item.id)
      : source
    assert.deepEqual(item.value, original, item.path + ': ' + item.id)
  }
})
