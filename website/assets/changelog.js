import { data, element, githubFallback } from './site.js'
import { markdown } from './markdown.js'

const timeline = document.getElementById('timeline')
const filters = [...document.querySelectorAll('[data-filter]')]
function render(rows, filter) {
  const nodes = []
  rows.forEach((row, index) => {
    const beta = /-beta\./i.test(row.version)
    if (filter === 'beta' && !beta) return
    if (filter === 'stable' && (beta || /未发布/.test(row.date))) return
    const article = element('article', undefined, 'log-entry')
    const box = element('div', undefined, 'log-inner')
    const header = element('header')
    header.append(element('h2', row.version), element('span', row.date))
    const body = element('div', undefined, 'log-body')
    body.append(markdown(row.body, { idPrefix: 'release-' + index, copyCode: false }).fragment)
    box.append(header, body)
    article.append(box)
    nodes.push(article)
  })
  timeline.replaceChildren(...nodes)
  if (!nodes.length) timeline.append(element('p', '这里暂时没有版本记录。'))
  document.getElementById('version-count').textContent = '共 ' + nodes.length + ' 个版本'
  filters.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.filter === filter)))
}
data('changelog')
  .then((rows) => {
    render(rows, 'all')
    filters.forEach((button) => button.addEventListener('click', () => render(rows, button.dataset.filter)))
  })
  .catch(() => githubFallback(timeline, '在 GitHub 阅读更新日志 ↗', '/blob/main/CHANGELOG.md'))
