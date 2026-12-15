// Only the keywords in the shipped manifest schema are needed on this static site.
function fields(value, schema, defs, path) {
  if (schema.$ref) return fields(value, defs[schema.$ref.split('/').at(-1)], defs, path)
  const issues = []
  if (Object.hasOwn(schema, 'const') && value !== schema.const) issues.push(path + ' 需要使用 ' + schema.const)
  if (schema.enum && !schema.enum.includes(value)) issues.push(path + ' 可选 ' + schema.enum.join(' / '))
  if (schema.type === 'object' || schema.properties || schema.required) {
    if (!value || Array.isArray(value) || typeof value !== 'object') return [path + ' 应当是一个 JSON 对象']
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) issues.push('缺少 ' + key)
    }
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) issues.push(...fields(value[key], field, defs, key))
    }
  }
  if (schema.type === 'array' || schema.contains) {
    if (!Array.isArray(value)) return [path + ' 应当是列表']
    if (schema.items) value.forEach((item, i) => issues.push(...fields(item, schema.items, defs, path + '[' + i + ']')))
    if (schema.uniqueItems && new Set(value).size !== value.length) issues.push(path + ' 含有重复项')
    if (schema.contains && !value.some(item => !fields(item, schema.contains, defs, path).length)) {
      issues.push(path + ' 需要包含 ' + schema.contains.const)
    }
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return [path + ' 应当是文本']
    if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)) issues.push(path + ' 长度超出允许范围')
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) issues.push(path + ' 格式有误，请参照示例')
  }
  if (schema.if && !fields(value, schema.if, defs, path).length) issues.push(...fields(value, schema.then, defs, path))
  return issues
}
export function checkCreatorManifest(value, schema) {
  const issues = fields(value, schema, schema.$defs, 'manifest')
  if (typeof value?.id === 'string' && (value.id.startsWith('official.') || value.id === 'creators.signal-deck')) {
    issues.push('这个 id 已为内置扩展保留，请换成自己的标识，例如 lin.focus-clock。')
  }
  return issues
}
