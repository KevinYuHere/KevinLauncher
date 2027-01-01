import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { canonicalPackEntries, canonicalPackEntry, collectPackEntries } from './pack-entries.mjs'
import bundled from './bundled-packs.json' with { type: 'json' }

/**
 * Build the Theme SDK download from the editable sources.
 *
 * The default run regenerates every shipped .kltheme and the SDK ZIP. During
 * parallel work, `--sdk-only` rebuilds just the ZIP from the existing pack
 * archives so a shared .kltheme is not rewritten by the SDK owner.
 */
const root = dirname(fileURLToPath(import.meta.url))
const sdkOnly = process.argv.includes('--sdk-only')
const packs = Object.keys(bundled)
const zipOptions = { level: 9, mtime: new Date(2020, 0, 1) }

async function pack(id, sources) {
  if (sdkOnly) return readFile(join(root, id + '.kltheme'))
  const archive = zipSync(sources, zipOptions)
  await writeFile(join(root, id + '.kltheme'), archive)
  return archive
}

const kit = {}
for (const name of ['manifest.schema.json', 'parameters.schema.json']) {
  kit[name] = canonicalPackEntry(name, await readFile(join(root, name)))
}

for (const id of packs) {
  const sources = id === 'creators.signal-deck' || id === 'official.qinglan'
    ? canonicalPackEntries(await collectPackEntries(join(root, id)))
    : await collectPackEntries(join(root, id))
  const archive = await pack(id, sources)
  kit[id + '.kltheme'] = archive
  for (const [name, bytes] of Object.entries(sources)) kit[id + '/' + name] = bytes
}

const examplesRoot = join(root, 'examples')
const exampleEntries = (await readdir(examplesRoot, { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .sort((a, b) => a.name.localeCompare(b.name, 'en'))
for (const entry of exampleEntries) {
  const id = 'examples/' + entry.name
  const sources = await collectPackEntries(join(examplesRoot, entry.name))
  const archive = await pack(id, sources)
  kit[id + '.kltheme'] = archive
  for (const [name, bytes] of Object.entries(sources)) kit[id + '/' + name] = bytes
}

for (const name of (await readdir(join(root, 'docs'))).sort()) {
  kit['docs/' + name] = canonicalPackEntry(name, await readFile(join(root, 'docs', name)))
}

await writeFile(join(root, 'KevinLauncher-Theme-SDK.zip'), zipSync(kit, zipOptions))
console.log(
  'Built KevinLauncher-Theme-SDK.zip with ' +
    packs.length +
    ' packs, ' +
    exampleEntries.length +
    ' examples and ' +
    Object.keys(kit).length +
    ' entries' +
    (sdkOnly ? ' (sdk-only; pack archives reused)' : '')
)
