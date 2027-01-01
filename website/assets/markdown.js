import { bindCopy } from './copy.mjs'
import { element, siteRoot } from './site.js'

function safeUrl(raw) {
  if (/^https?:\/\//i.test(raw)) return raw
  if (raw.startsWith('#')) return raw
  if (/^(?:\.\.\/|\.\/)?assets\//.test(raw))
    return new URL(raw.replace(/^(?:\.\.\/|\.\/)/, ''), siteRoot).href
  if (/^\.\.?\/[\w%/.-]+\.md(?:#[\w%-]+)?$/i.test(raw)) {
    const [file, anchor] = raw.split('#')
    const slug = file.split('/').at(-1).replace(/\.md$/i, '')
    const url = new URL('docs/', siteRoot)
    url.searchParams.set('doc', slug)
    if (anchor) url.hash = anchor
    return url.href
  }
  return null
}
function inline(parent, value) {
  const token = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\))/g
  let pos = 0
  for (const match of value.matchAll(token)) {
    parent.append(value.slice(pos, match.index))
    const text = match[0]
    if (text.startsWith('`')) parent.append(element('code', text.slice(1, -1)))
    else if (text.startsWith('**')) {
      const strong = element('strong')
      inline(strong, text.slice(2, -2))
      parent.append(strong)
    }
    else {
      const parts = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(text)
      const url = safeUrl(parts[2])
      if (url) {
        const anchor = element('a', parts[1])
        anchor.href = url
        parent.append(anchor)
      } else parent.append(parts[1])
    }
    pos = match.index + text.length
  }
  parent.append(value.slice(pos))
}
const blockStart = /^(?:#{1,6} |\s*[-*+] |\s*\d+[.)] |>|\s*`{3}|\s*\||---+$)/
export function markdown(source, { omitTitle = false, copyCode = true, idPrefix = 'section' } = {}) {
  const lines = source.replace(/\r/g, '').split('\n')
  const fragment = document.createDocumentFragment()
  const headings = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i++].trim()
    if (!line || /^---+$/.test(line)) continue
    if (/^`{3}/.test(line)) {
      const code = []
      while (i < lines.length && !/^\s*`{3}/.test(lines[i])) code.push(lines[i++])
      if (i < lines.length) i++
      const wrap = element('div', undefined, 'code-block')
      const pre = element('pre')
      const text = code.join('\n')
      pre.append(element('code', text))
      if (copyCode) {
        const button = element('button', '复制代码', 'copy-code')
        bindCopy(button, text)
        wrap.append(button)
      }
      wrap.append(pre)
      fragment.append(wrap)
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      if (omitTitle && heading[1].length === 1) continue
      const node = element('h' + Math.min(6, Math.max(2, heading[1].length)))
      inline(node, heading[2])
      node.id = idPrefix + '-' + (headings.length + 1)
      headings.push(node)
      fragment.append(node)
      continue
    }
    if (line.startsWith('|')) {
      const rows = [line]
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++].trim())
      const table = element('table')
      for (const [index, row] of rows.entries()) {
        const cols = row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split(/(?<!\\)\|/)
          .map((cell) => cell.replace(/\\\|/g, '|').trim())
        if (cols.every((value) => /^:?-+:?$/.test(value))) continue
        const tr = element('tr')
        for (const col of cols) {
          const cell = element(index === 0 ? 'th' : 'td')
          if (!index) cell.scope = 'col'
          inline(cell, col)
          tr.append(cell)
        }
        table.append(tr)
      }
      const wrap = element('div', undefined, 'table-wrap')
      wrap.append(table)
      fragment.append(wrap)
      continue
    }
    if (line.startsWith('>')) {
      const block = [line]
      while (i < lines.length && /^\s*>/.test(lines[i])) block.push(lines[i++].trim())
      const quote = element('blockquote')
      inline(
        quote,
        block
          .map((s) => s.replace(/^>\s?/, ''))
          .join(' ')
          .replace(
            /\[!(NOTE|IMPORTANT|WARNING|TIP|CAUTION)\]/,
            (_, id) =>
              ({ NOTE: '说明', IMPORTANT: '重要', WARNING: '注意', TIP: '提示', CAUTION: '注意' })[id] + '　',
          ),
      )
      fragment.append(quote)
      continue
    }
    const listMatch = /^(?:([-*+])|(\d+)[.)])\s+(.+)$/.exec(line)
    if (listMatch) {
      const numbered = Boolean(listMatch[2])
      const list = element(numbered ? 'ol' : 'ul')
      if (numbered) list.start = Number(listMatch[2])
      let value = listMatch[3]
      const nextItem = numbered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/
      for (;;) {
        while (i < lines.length && lines[i].trim() && !blockStart.test(lines[i].trim()))
          value += ' ' + lines[i++].trim()
        const item = element('li')
        inline(item, value)
        list.append(item)
        const next = i < lines.length && nextItem.exec(lines[i])
        if (!next) break
        value = next[1]
        i++
      }
      fragment.append(list)
      continue
    }
    const para = element('p')
    const text = [line]
    while (i < lines.length && lines[i].trim() && !blockStart.test(lines[i].trim()))
      text.push(lines[i++].trim())
    inline(para, text.join(' '))
    fragment.append(para)
  }
  return { fragment, headings }
}
