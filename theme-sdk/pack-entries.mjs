import { readdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

// Theme sources are checked out on Windows and Linux. Known text entries must
// be archived with canonical LF bytes; every other extension stays untouched.
const textTypes = new Set(['.css', '.frag', '.json', '.md', '.svg', '.mjs'])

export function isPackText(name) {
  return textTypes.has(extname(name).toLowerCase())
}

export function canonicalPackEntry(name, bytes) {
  if (!isPackText(name)) return bytes
  const source = Buffer.from(bytes).toString('utf8')
  const canonical = source.replace(/\r\n?/g, '\n')
  return canonical === source ? Buffer.from(bytes) : Buffer.from(canonical, 'utf8')
}

export function canonicalPackEntries(files) {
  const canonical = {}
  for (const [name, bytes] of Object.entries(files))
    canonical[name] = canonicalPackEntry(name, bytes)
  return canonical
}

/** Read a pack directory in stable archive order. */
export async function collectPackEntries(directory, prefix = '') {
  const entries = await readdir(join(directory, prefix), { withFileTypes: true })
  const files = {}
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const name = prefix + entry.name
    if (entry.isDirectory()) Object.assign(files, await collectPackEntries(directory, name + '/'))
    else if (entry.isFile()) files[name] = await readFile(join(directory, name))
  }
  return files
}
