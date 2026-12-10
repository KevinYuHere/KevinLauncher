import './ambience.js'

export const repository = 'https://github.com/KevinYuHere/KevinLauncher'
export const siteRoot = new URL('../', import.meta.url)
export function element(tag, value, className) {
  const node = document.createElement(tag)
  if (value !== undefined) node.textContent = value
  if (className) node.className = className
  return node
}
export function link(label, url, className) {
  const anchor = element('a', label, className)
  anchor.href = url
  return anchor
}
const requests = new Map()
export function data(name) {
  if (!requests.has(name))
    requests.set(
      name,
      fetch(new URL('data/' + name + '.json', siteRoot)).then((response) => {
        if (!response.ok) throw Error('读取资料失败')
        return response.json()
      }),
    )
  return requests.get(name)
}
export function githubFallback(target, label, route) {
  target.replaceChildren(link(label, repository + route, 'text-link'))
}
export function bytes(size) {
  return Number.isFinite(size)
    ? size < 1048576
      ? Math.ceil(size / 1024) + ' KB'
      : (size / 1048576).toFixed(1) + ' MB'
    : ''
}
export async function copy(text, button) {
  const original = button.textContent
  try {
    await navigator.clipboard.writeText(text)
    button.textContent = '已复制'
  } catch {
    button.textContent = '请手动选中复制'
  }
  setTimeout(() => {
    button.textContent = original
  }, 1600)
}
const themeToggle = document.querySelector('#theme-toggle')
const menuToggle = document.querySelector('#nav-toggle')
const panel = document.querySelector('#theme-panel')
const menu = document.querySelector('#nav-mobile')
function hide(popup, toggle) {
  popup.hidden = true
  toggle.setAttribute('aria-expanded', 'false')
  if (toggle === menuToggle) toggle.setAttribute('aria-label', '打开导航')
}
function togglePopup(popup, toggle, sibling, siblingToggle) {
  const opening = popup.hidden
  hide(sibling, siblingToggle)
  popup.hidden = !opening
  toggle.setAttribute('aria-expanded', String(opening))
  if (opening) {
    if (toggle === menuToggle) toggle.setAttribute('aria-label', '收起导航')
    const first = popup.querySelector('[aria-pressed=true], [aria-current="page"]') || popup.querySelector('a, button')
    first?.focus()
  }
}
themeToggle.addEventListener('click', () => togglePopup(panel, themeToggle, menu, menuToggle))
menuToggle.addEventListener('click', () => togglePopup(menu, menuToggle, panel, themeToggle))
const themeOptions = [...panel.querySelectorAll('[data-theme-choice]')]
function markTheme() {
  const selected = document.documentElement.dataset.theme || 'hacker'
  document.querySelector('meta[name="theme-color"]').content = selected === 'light' ? '#f4f8fc' : '#050a12'
  themeOptions.forEach((item) =>
    item.setAttribute('aria-pressed', String(item.dataset.themeChoice === selected)),
  )
}
markTheme()
themeOptions.forEach((item) =>
  item.addEventListener('click', () => {
    document.documentElement.dataset.theme = item.dataset.themeChoice
    try {
      localStorage.setItem('kl-web-theme', item.dataset.themeChoice)
    } catch {
      /* Session-only theme. */
    }
    markTheme()
    hide(panel, themeToggle)
    themeToggle.focus()
  }),
)
document.addEventListener('pointerdown', (event) => {
  if (!panel.contains(event.target) && !themeToggle.contains(event.target)) hide(panel, themeToggle)
  if (!menu.contains(event.target) && !menuToggle.contains(event.target)) hide(menu, menuToggle)
})
document.addEventListener('focusin', (event) => {
  if (!panel.contains(event.target) && !themeToggle.contains(event.target)) hide(panel, themeToggle)
  if (!menu.contains(event.target) && !menuToggle.contains(event.target)) hide(menu, menuToggle)
})
menu.addEventListener('click', (event) => {
  if (event.target.closest('a')) hide(menu, menuToggle)
})
matchMedia('(min-width: 801px)').addEventListener('change', (event) => {
  if (event.matches) hide(menu, menuToggle)
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (!panel.hidden) {
    hide(panel, themeToggle)
    themeToggle.focus()
  }
  if (!menu.hidden) {
    hide(menu, menuToggle)
    menuToggle.focus()
  }
})
data('releases')
  .then((info) => {
    if (Number.isInteger(info.stars)) {
      const github = document.querySelector('.gh-link')
      github.querySelector('[data-stars]').textContent = String(info.stars)
      github.setAttribute('aria-label', 'GitHub 仓库，' + info.stars + ' 颗星')
    }
  })
  .catch(() => {})
