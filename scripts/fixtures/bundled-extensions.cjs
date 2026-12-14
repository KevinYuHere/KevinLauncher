// Use the same package contents in renderer-only acceptance as in a normal installation.
const path = require('node:path')
const fs = require('node:fs')
const { Module } = require('node:module')
const { buildSync } = require('esbuild')
const { unzipSync } = require('fflate')

module.exports = function bundledExtensions(launcherVersion = require('../../package.json').version) {
  const root = path.resolve(__dirname, '../..')
  const js = buildSync({
    entryPoints: [path.join(root, 'src/main/services/themePackage.ts')],
    alias: { '@shared': path.join(root, 'src/shared') }, bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['electron']
  }).outputFiles[0].text
  const compiled = new Module(__filename, module)
  compiled._compile(js, __filename)
  return ['official.classics', 'official.kevinhud', 'creators.signal-deck'].map(id => {
    const archive = unzipSync(fs.readFileSync(path.join(root, 'theme-sdk', id + '.kltheme')))
    const files = new Map(Object.entries(archive).map(([name, data]) => [name, Buffer.from(data)]))
    return Object.assign(compiled.exports.compileTheme(files, launcherVersion), { source: 'bundled' })
  })
}
