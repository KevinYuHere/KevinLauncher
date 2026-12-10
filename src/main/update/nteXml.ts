/**
 * Small, strict XML reader/writer for the official NTE launcher metadata.
 *
 * The game's metadata is XML but the project deliberately has no XML
 * dependency. This parser accepts only the element/attribute/text subset used
 * by those files and rejects DTDs, entities and malformed input instead of
 * guessing. It is an independent implementation; see `nteProtocol.ts` for the
 * fixed upstream format reference.
 */

export interface XmlElement {
  name: string
  attributes: Array<[string, string]>
  children: XmlElement[]
  /** Concatenated direct text children (element-only nodes contain whitespace). */
  text: string
}

const NAME_RE = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/
const MAX_DEPTH = 64
const MAX_ELEMENTS = 200_000
const MAX_ATTRIBUTES = 128

function invalid(reason: string): never {
  throw new Error('XML 格式无效：' + reason)
}

function decodeEntity(raw: string): string {
  if (raw === 'amp') return '&'
  if (raw === 'lt') return '<'
  if (raw === 'gt') return '>'
  if (raw === 'quot') return '"'
  if (raw === 'apos') return "'"
  const code = raw.startsWith('#x') || raw.startsWith('#X')
    ? Number.parseInt(raw.slice(2), 16)
    : raw.startsWith('#') ? Number.parseInt(raw.slice(1), 10) : Number.NaN
  if (!Number.isSafeInteger(code) || code <= 0 || code > 0x10ffff ||
      (code >= 0xd800 && code <= 0xdfff)) invalid('字符引用无效')
  return String.fromCodePoint(code)
}

function decodeText(value: string): string {
  let result = ''
  let index = 0
  while (index < value.length) {
    const ampersand = value.indexOf('&', index)
    if (ampersand < 0) {
      result += value.slice(index)
      break
    }
    result += value.slice(index, ampersand)
    const semicolon = value.indexOf(';', ampersand + 1)
    if (semicolon < 0 || semicolon - ampersand > 32) invalid('实体未闭合')
    result += decodeEntity(value.slice(ampersand + 1, semicolon))
    index = semicolon + 1
  }
  return result
}

function addText(node: XmlElement, raw: string, maxText: number): void {
  if (!raw) return
  const decoded = decodeText(raw)
  if (node.text.length + decoded.length > maxText) invalid('文本过长')
  node.text += decoded
}

/** Parse one XML document. `maxText` bounds the total text length per node. */
export function parseXml(input: string, maxText = 64 * 1024 * 1024): XmlElement {
  let text = input.startsWith('\ufeff') ? input.slice(1) : input
  if (text.length > 128 * 1024 * 1024) invalid('文档过大')
  let index = 0
  let root: XmlElement | null = null
  const stack: XmlElement[] = []
  let elements = 0

  const current = (): XmlElement | undefined => stack[stack.length - 1]

  while (index < text.length) {
    const lt = text.indexOf('<', index)
    if (lt < 0) {
      const tail = text.slice(index)
      const open = current()
      if (open) addText(open, tail, maxText)
      else if (tail.trim()) invalid('根元素之外的文本')
      index = text.length
      break
    }
    if (lt > index) {
      const chunk = text.slice(index, lt)
      if (!current()) {
        if (chunk.trim()) invalid('根元素之外的文本')
      } else addText(current()!, chunk, maxText)
      index = lt
    }
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      if (end < 0) invalid('注释未闭合')
      index = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', index)) {
      if (!current()) invalid('根元素之外的 CDATA')
      const end = text.indexOf(']]>', index + 9)
      if (end < 0) invalid('CDATA 未闭合')
      const value = text.slice(index + 9, end)
      if (current()!.text.length + value.length > maxText) invalid('文本过长')
      current()!.text += value
      index = end + 3
      continue
    }
    if (text.startsWith('<!', index)) invalid('不允许 DTD/实体声明')
    if (text.startsWith('<?', index)) {
      const end = text.indexOf('?>', index + 2)
      if (end < 0) invalid('处理指令未闭合')
      index = end + 2
      continue
    }
    if (text.startsWith('</', index)) {
      const end = text.indexOf('>', index + 2)
      if (end < 0) invalid('结束标签未闭合')
      const name = text.slice(index + 2, end).trim()
      if (!NAME_RE.test(name)) invalid('结束标签名称无效')
      const open = stack.pop()
      if (!open || open.name !== name) invalid('结束标签不匹配')
      index = end + 1
      continue
    }

    // Opening tag.
    let cursor = index + 1
    const nameStart = cursor
    while (cursor < text.length && /[A-Za-z0-9_.:-]/.test(text[cursor])) cursor++
    const name = text.slice(nameStart, cursor)
    if (!NAME_RE.test(name)) invalid('元素名称无效')
    const node: XmlElement = { name, attributes: [], children: [], text: '' }
    let selfClosing = false
    for (;;) {
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++
      if (cursor >= text.length) invalid('开始标签未闭合')
      if (text[cursor] === '>') { cursor++; break }
      if (text[cursor] === '/' && text[cursor + 1] === '>') { cursor += 2; selfClosing = true; break }
      const attrStart = cursor
      while (cursor < text.length && /[A-Za-z0-9_.:-]/.test(text[cursor])) cursor++
      const attrName = text.slice(attrStart, cursor)
      if (!NAME_RE.test(attrName)) invalid('属性名称无效')
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++
      if (text[cursor] !== '=') invalid('属性缺少等号')
      cursor++
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++
      const quote = text[cursor]
      if (quote !== '"' && quote !== "'") invalid('属性值未加引号')
      cursor++
      const valueStart = cursor
      const valueEnd = text.indexOf(quote, valueStart)
      if (valueEnd < 0) invalid('属性值未闭合')
      const value = decodeText(text.slice(valueStart, valueEnd))
      if (text.indexOf('<', valueStart) >= 0 && text.indexOf('<', valueStart) < valueEnd) {
        invalid('属性值包含未转义的 <')
      }
      if (node.attributes.some(([key]) => key === attrName)) invalid('属性重复')
      if (node.attributes.length >= MAX_ATTRIBUTES) invalid('属性过多')
      node.attributes.push([attrName, value])
      cursor = valueEnd + 1
    }

    elements++
    if (elements > MAX_ELEMENTS) invalid('元素过多')
    if (stack.length >= MAX_DEPTH) invalid('嵌套过深')
    if (stack.length === 0) {
      if (root) invalid('存在多个根元素')
      root = node
    } else stack[stack.length - 1].children.push(node)
    if (!selfClosing) stack.push(node)
    index = cursor
  }

  if (stack.length) invalid('元素未闭合')
  if (!root) invalid('缺少根元素')
  return root
}

export function xmlAttribute(node: XmlElement | undefined, name: string): string | undefined {
  return node?.attributes.find(([key]) => key === name)?.[1]
}

export function xmlChild(node: XmlElement | undefined, name: string): XmlElement | undefined {
  return node?.children.find((child) => child.name === name)
}

export function xmlChildren(node: XmlElement | undefined, name: string): XmlElement[] {
  return node?.children.filter((child) => child.name === name) ?? []
}

export function xmlText(node: XmlElement | undefined): string {
  return node?.text.trim() ?? ''
}

export function setXmlAttribute(node: XmlElement, name: string, value: string): void {
  const existing = node.attributes.find(([key]) => key === name)
  if (existing) existing[1] = value
  else node.attributes.push([name, value])
}

export function removeXmlAttribute(node: XmlElement, name: string): void {
  node.attributes = node.attributes.filter(([key]) => key !== name)
}

/** Ensure a child exists (a leaf without attributes/text). */
export function ensureXmlChild(node: XmlElement, name: string): XmlElement {
  const existing = xmlChild(node, name)
  if (existing) return existing
  const created: XmlElement = { name, attributes: [], children: [], text: '' }
  node.children.push(created)
  return created
}

export function setXmlText(node: XmlElement, value: string): void {
  node.text = value
}

export function removeXmlChildren(node: XmlElement, name: string): void {
  node.children = node.children.filter((child) => child.name !== name)
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;')
}

function serializeNode(node: XmlElement): string {
  const attributes = node.attributes.map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join('')
  if (node.children.length === 0) {
    return node.text
      ? `<${node.name}${attributes}>${escapeText(node.text)}</${node.name}>`
      : `<${node.name}${attributes}/>`
  }
  return `<${node.name}${attributes}>${node.children.map(serializeNode).join('')}</${node.name}>`
}

/** Serialize a parsed document. Formatting is normalised; contents are preserved. */
export function serializeXml(root: XmlElement): string {
  return '<?xml version="1.0" encoding="utf-8"?>\n' + serializeNode(root) + '\n'
}
