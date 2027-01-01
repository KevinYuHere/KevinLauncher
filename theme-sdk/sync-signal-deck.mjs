import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import { collectPackEntries, canonicalPackEntries } from './pack-entries.mjs'

/**
 * Signal-Deck-only SDK sync.
 *
 * The whole SDK is rebuilt by the release pipeline. During parallel work on one
 * pack we only refresh this pack's entries so the shared SDK archive does not
 * need a whole-generator run and other packs are left byte-for-byte untouched.
 */
const root = fileURLToPath(new URL('.', import.meta.url))
const id = 'creators.signal-deck'
const archivePath = join(root, id + '.kltheme')
const zipPath = join(root, 'KevinLauncher-Theme-SDK.zip')

const files = canonicalPackEntries(await collectPackEntries(join(root, id)))

const previous = unzipSync(new Uint8Array(await readFile(zipPath)))
const next = { ...previous }
for (const name of Object.keys(next)) {
  if (name === id + '.kltheme' || name === id || name.startsWith(id + '/')) delete next[name]
}
next[id + '.kltheme'] = new Uint8Array(await readFile(archivePath))
for (const [name, bytes] of Object.entries(files)) next[id + '/' + name] = new Uint8Array(bytes)
await writeFile(
  zipPath,
  zipSync(next, { level: 9, mtime: new Date(2020, 0, 1) })
)
console.log(`Synced ${id}: ${Object.keys(files).length} sources into KevinLauncher-Theme-SDK.zip`)
