import postcss from 'postcss'
import { DOMParser, DOMImplementation, XMLSerializer } from '@xmldom/xmldom'
import { themeAsset } from '@shared/themePack'

const filters = new Set([
  'color',
  'background-color',
  'background-image',
  'border-color',
  'border-radius',
  'border-width',
  'border-style',
  'box-shadow',
  'opacity',
  'fill',
  'stroke',
  'stroke-width',
  'background-size',
  'background-position',
  'background-repeat',
  'mask-image',
  'mask-position',
  'mask-size',
  'mask-repeat'
])
const slots = /^\.(?:surface|rim|facet|mark)(?::hover)?$/
export function scopedThemeCss(
  source: string,
  id: string,
  assets: Set<string>,
  warn: (s: string) => void,
  revision?:string
): string {
  const input = postcss.parse(source),
    result = postcss.root()
  for (const node of input.nodes) {
    if (node.type === 'comment') continue
    if (node.type !== 'rule' || !node.selectors.every((s) => slots.test(s))) {
      warn('已忽略不属于装饰层的 CSS 规则')
      continue
    }
    const rule = postcss.rule({
      selector: node.selectors.map((s) => '[data-theme-pkg="' + id + '"] ' + s).join(',')
    })
    for (const declaration of node.nodes) {
      if (declaration.type !== 'decl' || !filters.has(declaration.prop) || declaration.important) {
        warn('已忽略受保护的样式')
        continue
      }
      let value = declaration.value
      if (value.length > 256 || /[\\@;{}<>]/.test(value)) {
        warn('样式值无效')
        continue
      }
      const asset = /^url\(["']?(assets\/[\w./-]+)["']?\)$/.exec(value)
      if (asset && assets.has(asset[1])) value = 'url("' + themeAsset(id, asset[1],revision) + '")'
      else if (
        !/^[\w\s#.,%()+/-]+$/.test(value) ||
        [...value.replaceAll('var(--kl-accent)', '#000').matchAll(/([\w-]+)\s*\(/g)].some(
          (m) => !['rgb', 'rgba', 'hsl', 'hsla', 'linear-gradient', 'radial-gradient', 'color-mix', 'clamp'].includes(m[1])
        )
      ) {
        warn('已忽略外部资源或不受支持的效果')
        continue
      }
      rule.append({ prop: declaration.prop, value })
    }
    result.append(rule)
  }
  return result.toString()
}

const svgElements = new Set([
  'svg',
  'g',
  'defs',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath'
])
const geometry = new Set([
  'viewBox',
  'x',
  'y',
  'width',
  'height',
  'cx',
  'cy',
  'rx',
  'ry',
  'r',
  'x1',
  'y1',
  'x2',
  'y2',
  'd',
  'points',
  'transform',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'gradientUnits',
  'gradientTransform',
  'offset',
  'fill-rule'
])
export function cleanThemeSvg(source: string, namespace: string, warn: (s: string) => void) {
  if (/<!doctype|<!entity/i.test(source)) throw Error('SVG 包含不受支持的文档声明')
  const doc = new DOMParser({
    onError: () => {
      throw Error('SVG 文件格式无效')
    }
  }).parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (!root || root.tagName !== 'svg') throw Error('需要 SVG 图形')
  const output = new DOMImplementation().createDocument('http://www.w3.org/2000/svg', 'svg', null)
  let nodes = 0
  function copy(el: typeof root & {}, out: NonNullable<typeof output.documentElement>, depth: number) {
    if (++nodes > 4000 || depth > 32) throw Error('SVG 图形过于复杂')
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes.item(i)!,
        key = a.name,
        value = a.value
      if (key === 'xmlns') continue
      if (key === 'id' && /^[\w-]{1,60}$/.test(value)) out.setAttribute(key, namespace + '-' + value)
      else if (['fill', 'stroke', 'stop-color', 'clip-path'].includes(key)) {
        const ref = /^url\(#([\w-]+)\)$/.exec(value)
        if (ref) out.setAttribute(key, 'url(#' + namespace + '-' + ref[1] + ')')
        else if (/^(?:#[a-f\d]{3,8}|none|currentColor|transparent|white|black)$/i.test(value))
          out.setAttribute(key, value)
        else warn('已忽略 SVG 外部颜色或引用')
      } else if (geometry.has(key) && value.length <= 16384 && /^[\w +.,()%\-]+$/.test(value))
        out.setAttribute(key, value)
      else warn('已忽略 SVG 属性 ' + key)
    }
    for (let i = 0; i < el.childNodes.length; i++) {
      const child = el.childNodes.item(i)
      if (!child || child.nodeType !== 1) continue
      const elem = child as typeof el
      if (!svgElements.has(elem.tagName)) {
        warn('已忽略 SVG 元素 ' + elem.tagName)
        continue
      }
      const dest = output.createElementNS('http://www.w3.org/2000/svg', elem.tagName)
      out.appendChild(dest)
      copy(elem, dest, depth + 1)
    }
  }
  copy(root, output.documentElement!, 0)
  return new XMLSerializer().serializeToString(output)
}

/** Accept an expression-oriented ES 3 fragment body with one main and bounded,
 * immutable loop counters. The worker supplies declarations for every input. */
export function checkThemeShader(source: string) {
  if (source.length > 12000) throw Error('着色器超过 12 KB')
  const text = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
    .replace(/^\s*#version 300 es\b/m, '')
    .replace(/precision\s+(lowp|mediump|highp)\s+float\s*;/g, '')
  function reject(index: number, detail: string): never {
    throw Error('着色器第 ' + text.slice(0, index).split('\n').length + ' 行：' + detail)
  }
  for (const match of text.matchAll(
    /#|\b(?:uniform|buffer|shared|while|do|discard|sampler\w*|image\w*|atomic\w*|gl_\w+|subroutine)\b/g
  ))
    reject(match.index, '使用了未开放的指令')
  const functions = [...text.matchAll(/\b\w+\s+(\w+)\s*\([^;{}]*\)\s*\{/g)].filter(
    (m) => m[1] !== 'for' && m[1] !== 'if'
  )
  if (functions.length !== 1 || functions[0][1] !== 'main' || !/void\s+main\s*\(\s*\)/.test(text))
    throw Error('着色器必须只定义 void main()')
  let work = 1
  for (const loop of text.matchAll(/\bfor\b/g)) {
    const tail = text.slice(loop.index)
    const shape =
      /^for\s*\(\s*int\s+(\w+)\s*=\s*0\s*;\s*\1\s*<\s*(\d+)\s*;\s*(?:\+\+\1|\1\+\+)\s*\)\s*\{/.exec(tail)
    if (!shape || Number(shape[2]) > 32) reject(loop.index, '循环需使用 0 到 32 以内的固定次数')
    const name = shape![1]
    let depth = 1,
      end = shape![0].length
    for (; end < tail.length && depth; end++) {
      if (tail[end] === '{') depth++
      else if (tail[end] === '}') depth--
    }
    const body = tail.slice(shape![0].length, end)
    if (
      new RegExp('(?:\\+\\+|--)\\s*' + name + '\\b|\\b' + name + '\\s*(?:[+*/%&|^-]?=(?!=)|\\+\\+|--)').test(
        body
      )
    )
      reject(loop.index, '循环内不能修改计数器')
    // A zero-trip loop contributes no work and must not clear the remaining shader budget.
    work *= Math.max(1, Number(shape![2]))
    if (work > 128) reject(loop.index, '循环计算量超出预算')
  }
  if ((text.match(/\b(?:texture\w*|texelFetch\w*)\s*\(/g)?.length ?? 0) * work > 64)
    throw Error('着色器纹理采样次数超出预算')
  return text.trim()
}
