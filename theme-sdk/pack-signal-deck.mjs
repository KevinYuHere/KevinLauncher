import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { collectPackEntries, canonicalPackEntries } from './pack-entries.mjs'

const root = fileURLToPath(new URL('./creators.signal-deck/', import.meta.url))
const files = canonicalPackEntries(await collectPackEntries(root))
const archive = zipSync(files, {level: 9, mtime: new Date(2020, 0, 1)})
await writeFile(new URL('./creators.signal-deck.kltheme', import.meta.url), archive)
