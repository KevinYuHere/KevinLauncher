import { data, element, githubFallback, link, repository } from './site.js'
import { markdown } from './markdown.js'

const article = document.getElementById('doc-article')
const outline = document.getElementById('doc-outline')
const catalog = document.getElementById('docs-list')
const catalogPanel = document.getElementById('doc-catalog')
const contentsPanel = document.getElementById('doc-contents')
const edit = document.getElementById('doc-edit')
const modes = [...document.querySelectorAll('[data-doc-group]')]
const dialog = document.getElementById('search-dialog')
const input = document.getElementById('search-input')
const hits = document.getElementById('search-hits')
const count = document.getElementById('search-count')
const tools = [
  { kind: 'recipes', title: '扩展示例浏览器', text: '游戏适配 识别安装目录 进程 HUD 指标 时长 图库 事件 页面 元素 混搭 参数 模块 转场' },
  { kind: 'tokens', title: '令牌色卡与对比度', text: '颜色 对比度 亮色 暗色 色卡 tokens' },
  { kind: 'manifest', title: '清单预检器', text: 'manifest.json schema 校验 导入 文件' },
]
const mobile = matchMedia('(max-width: 800px)')
catalogPanel.open = !mobile.matches
mobile.addEventListener('change', () => {
  catalogPanel.open = !mobile.matches
})
const narrowOutline = matchMedia('(max-width: 74rem)')
function syncOutline() {
  contentsPanel.open = !narrowOutline.matches
}
syncOutline()
narrowOutline.addEventListener('change', syncOutline)
outline.addEventListener('click', (event) => {
  if (narrowOutline.matches && event.target.closest('a')) contentsPanel.open = false
})
let docs = []
let rendered = 0
function query(params) {
  return '?' + new URLSearchParams(params).toString()
}
function navigate(href, focus = true) {
  const target = new URL(href, location.href)
  history.pushState(null, '', target)
  render(focus)
}
function buttonLink(label, href, active = false) {
  const node = link(label, href)
  if (active) node.setAttribute('aria-current', 'page')
  return node
}
async function render(focus = false) {
  const current = ++rendered
  const params = new URLSearchParams(location.search)
  const selectedTool = tools.find((item) => item.kind === params.get('tool'))
  const requested = docs.find((doc) => doc.slug === params.get('doc'))
  const group = selectedTool
    ? 'creator'
    : requested?.group || (params.get('group') === 'creator' ? 'creator' : 'user')
  const groupDocs = docs.filter((doc) => doc.group === group)
  const selected = requested || groupDocs[0]
  if (!selected && !selectedTool) return
  modes.forEach((mode) => {
    if (mode.dataset.docGroup === group) mode.setAttribute('aria-current', 'page')
    else mode.removeAttribute('aria-current')
  })
  catalog.replaceChildren(
    ...groupDocs.map((doc) =>
      buttonLink(doc.title, query({ doc: doc.slug }), !selectedTool && doc === selected),
    ),
  )
  if (group === 'creator') {
    catalog.append(element('strong', '交互工具'))
    for (const tool of tools)
      catalog.append(buttonLink(tool.title, query({ tool: tool.kind }), tool === selectedTool))
  }
  outline.replaceChildren()
  edit.hidden = true
  article.replaceChildren()
  const title = selectedTool?.title || selected.title
  document.title = title + ' · KevinLauncher 文档'
  article.append(element('h2', title, 'article-title'))
  if (selectedTool) {
    const root = element('div')
    root.id = 'creator-tool'
    root.dataset.tool = selectedTool.kind
    article.append(root)
    try {
      const { mountCreatorTool } = await import('./creator-tools.js')
      if (current !== rendered) return
      await mountCreatorTool(root, selectedTool.kind)
    } catch {
      if (root.isConnected) root.textContent = '工具读取失败，请刷新重试。'
    }
  } else {
    const { fragment, headings } = markdown(selected.body, { omitTitle: true })
    article.append(fragment)
    headings.forEach((heading) => outline.append(link(heading.textContent, '#' + heading.id)))
    if (selected.source) {
      edit.href = repository + '/edit/main/' + selected.source.split('/').map(encodeURIComponent).join('/')
      edit.hidden = false
    }
    if (group === 'creator') {
      const complement = {
        '01-sdk': 'manifest',
        '02-sdk': 'manifest',
        '03-sdk': 'recipes',
        '04-sdk': 'tokens',
        '08-sdk': 'recipes',
      }[selected.slug]
      const tool = tools.find((item) => item.kind === complement)
      if (tool) article.append(link('打开' + tool.title, query({ tool: tool.kind }), 'tool-link'))
    }
  }
  if (current !== rendered) return
  contentsPanel.parentElement.hidden = !outline.children.length && edit.hidden
  if (focus) {
    if (mobile.matches) catalogPanel.open = false
    if (narrowOutline.matches) contentsPanel.open = false
    article.tabIndex = -1
    article.focus({ preventScroll: true })
    article.scrollIntoView({ behavior: 'instant', block: 'start' })
  } else if (/^#section-\d+$/.test(location.hash)) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'instant' })
  }
}
document.addEventListener('click', (event) => {
  const anchor = event.target.closest('a')
  if (
    !anchor ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  )
    return
  if (
    anchor.origin !== location.origin ||
    anchor.pathname !== location.pathname ||
    !anchor.search ||
    anchor.hash
  )
    return
  event.preventDefault()
  if (dialog.open) dialog.close()
  navigate(anchor.href)
})
addEventListener('popstate', () => {
  if (docs.length) render()
})
const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-CN', { granularity: 'word' }) : null
function words(value) {
  if (segmenter)
    return [...segmenter.segment(value)].filter((part) => part.isWordLike).map((part) => part.segment)
  return value.match(/[a-z0-9]+|[\u3400-\u9fff]/gi) || []
}
function search() {
  const term = input.value.trim().toLocaleLowerCase()
  const keys = [...new Set(words(term))]
  const entries = [
    ...docs.map((item) => ({ title: item.title, text: item.body, href: query({ doc: item.slug }) })),
    ...tools.map((tool) => ({ title: tool.title, text: tool.text, href: query({ tool: tool.kind }) })),
  ]
  const ranked = entries
    .map((entry) => {
      const title = entry.title.toLocaleLowerCase()
      const text = entry.text.toLocaleLowerCase()
      const found =
        !term ||
        title.includes(term) ||
        text.includes(term) ||
        (keys.length && keys.every((key) => text.includes(key) || title.includes(key)))
      const rank =
        (title.includes(term) ? 15 : 0) +
        (text.includes(term) ? 6 : 0) +
        keys.filter((key) => title.includes(key)).length
      return { entry, found, rank }
    })
    .filter((result) => result.found)
    .sort((a, b) => b.rank - a.rank)
  count.textContent = term
    ? ranked.length
      ? '找到 ' + ranked.length + ' 项'
      : '没有找到匹配内容，请试试其他关键词。'
    : '文档与工具'
  hits.replaceChildren()
  for (const { entry } of ranked) {
    const anchor = link(entry.title, entry.href)
    if (term) {
      const plain = entry.text
        .split('\n')
        .filter((row) => !/^#/.test(row))
        .join(' ')
        .replace(/[|`*]/g, '')
        .trim()
      const pos = Math.max(plain.toLocaleLowerCase().indexOf(term), 0)
      anchor.append(element('span', plain.slice(Math.max(0, pos - 12), pos + 64)))
    }
    hits.append(anchor)
  }
}
function openSearch() {
  if (dialog.open) return
  input.value = ''
  search()
  dialog.showModal()
  input.focus()
}
document.getElementById('open-search').addEventListener('click', openSearch)
document.getElementById('close-search').addEventListener('click', () => dialog.close())
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    openSearch()
  }
})
dialog.addEventListener('keydown', (event) => {
  const links = [...hits.querySelectorAll('a')]
  const index = links.indexOf(document.activeElement)
  if (event.key === 'ArrowDown' && links.length) {
    event.preventDefault()
    links[Math.min(index + 1, links.length - 1)].focus()
  }
  if (event.key === 'ArrowUp' && index >= 0) {
    event.preventDefault()
    ;(index ? links[index - 1] : input).focus()
  }
  if (event.key === 'Enter' && document.activeElement === input && links[0]) {
    event.preventDefault()
    links[0].click()
  }
})
input.addEventListener('input', search)
data('docs')
  .then((rows) => {
    docs = rows
    render()
    if (dialog.open) search()
  })
  .catch(() => githubFallback(article, '在 GitHub 阅读项目文档 ↗', '/tree/main/website/content'))
