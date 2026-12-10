import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { MODULE_HOST_FIELDS } from '../src/shared/themeModules'
import { canonicalPackEntry } from '../theme-sdk/pack-entries.mjs'

const root = 'theme-sdk'
const kit = unzipSync(readFileSync(join(root, 'KevinLauncher-Theme-SDK.zip')))

describe('downloadable creator SDK', () => {
  it('documents every public host field alongside the downloadable game and HUD examples', () => {
    const guide = Buffer.from(kit['docs/08-游玩回顾与游戏适配.md']).toString('utf8')
    for (const field of MODULE_HOST_FIELDS) expect(guide).toContain('`' + field + '`')
    const manifest = JSON.parse(Buffer.from(kit['examples/studio.playdesk/manifest.json']).toString('utf8'))
    expect(guide).toContain(manifest.minLauncherVersion)
    const schema = JSON.parse(Buffer.from(kit['manifest.schema.json']).toString('utf8'))
    expect(schema.properties.accentSource.const).toBe(manifest.accentSource)
    for (const capability of manifest.capabilities) expect(schema.properties.capabilities.items.enum).toContain(capability)
  })
  it('ships the current guides and editor schemas', () => {
    const guides = readdirSync(join(root, 'docs')).filter(name => name.endsWith('.md'))
    for (const path of [...guides.map(name => 'docs/' + name), 'manifest.schema.json', 'parameters.schema.json']) {
      expect(Buffer.from(kit[path]), path).toEqual(canonicalPackEntry(path, readFileSync(join(root, path))))
    }
  })

  for (const name of readdirSync(join(root, 'examples')).filter(file => file.endsWith('.kltheme'))) {
    it('imports the published ' + name + ' example at its declared minimum version', () => {
      const bytes = Buffer.from(kit['examples/' + name])
      expect(bytes.equals(readFileSync(join(root, 'examples', name)))).toBe(true)
      const files = new Map(Object.entries(unzipSync(bytes)).map(([path, data]) => [path, Buffer.from(data)]))
      const sourceRoot = join(root, 'examples', name.slice(0, -'.kltheme'.length))
      const sourceNames = readdirSync(sourceRoot, {recursive: true, withFileTypes: true})
        .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)
          .slice(sourceRoot.length + 1).replaceAll('\\', '/'))
      expect([...files.keys()].sort()).toEqual(sourceNames.sort())
      for (const [path, data] of files) {
        const archived = canonicalPackEntry(path, data)
        const source = canonicalPackEntry(path, readFileSync(join(sourceRoot, path)))
        expect(archived.equals(source), name + '/' + path).toBe(true)
      }
      const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8'))
      const pack = compileTheme(files, manifest.minLauncherVersion)
      expect(pack.manifest.id).toBe(name.slice(0, -'.kltheme'.length))
      expect(pack.warnings).toEqual([])
    })
  }
})
