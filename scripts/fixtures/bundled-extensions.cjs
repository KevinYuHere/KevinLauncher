// Use the same package contents in renderer-only acceptance as in a normal installation.
const path = require('node:path')
const fs = require('node:fs')
const { Module } = require('node:module')
const { buildSync } = require('esbuild')
const { unzipSync } = require('fflate')

const resources = new Map()
module.exports = function bundledExtensions(launcherVersion = require('../../package.json').version, output) {
  const root = path.resolve(__dirname, '../..')
  const js = buildSync({
    entryPoints: [path.join(root, 'src/main/services/themePackage.ts')],
    alias: { '@shared': path.join(root, 'src/shared') }, bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['electron']
  }).outputFiles[0].text
  const compiled = new Module(__filename, module)
  compiled._compile(js, __filename)
  const chunks = output && path.join(output, 'main', 'chunks')
  const archives = chunks && fs.existsSync(chunks) ? fs.readdirSync(chunks).filter(file=>file.endsWith('.kltheme')) : []
  const ids = Object.keys(require('../../theme-sdk/bundled-packs.json'))
  resources.clear()
  return ids.flatMap(id => {
    const name = archives.find(file => file.startsWith(id + '-'))
    // A comparison build may predate one of today's packs.
    if (archives.length && !name) return []
    const source = name ? path.join(chunks, name) : path.join(root, 'theme-sdk', id + '.kltheme')
    const archive = unzipSync(fs.readFileSync(source))
    const files = new Map(Object.entries(archive).map(([name, data]) => [name, Buffer.from(data)]))
    const pack = compiled.exports.compileTheme(files, launcherVersion)
    for (const file of pack.assetNames) {
      const ext = path.extname(file)
      const type = {'.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[ext]
      if (type) resources.set(id + '/' + file, {type, data:ext === '.svg' ? pack.svg[file] : files.get(file)})
    }
    return Object.assign(pack, { source: 'bundled' })
  })
}

// Restrict the preview protocol to compiled assets. In particular, raw SVG
// contents must never bypass the launcher's allowlist.
module.exports.assetResponse = function assetResponse(request) {
  const url = new URL(request.url)
  if (url.hostname !== 'theme-asset') return null
  const entry = resources.get(decodeURIComponent(url.pathname.slice(1)))
  return entry ? new Response(entry.data, { headers:{
      'Content-Type':entry.type,
      'X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; style-src 'none'; sandbox",
      'Access-Control-Allow-Origin':'*',
      'Cache-Control':'no-cache'
    }})
    : new Response(null, {status:404})
}
