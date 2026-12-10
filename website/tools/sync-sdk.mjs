import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { resolve, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const official = ['official.classics', 'official.kevinhud']
const packages = [...official, 'creators.signal-deck']
const rootFiles = ['KevinLauncher-Theme-SDK.zip', 'manifest.schema.json', 'parameters.schema.json']

async function replace(source, destination) {
  await rm(destination, { recursive: true, force: true })
  await cp(source, destination, { recursive: true })
}

/** Make the destination mirror contain exactly the source entries. */
export async function pruneSdkMirrors(source, dest) {
  const sourceEntries = await readdir(source, { withFileTypes: true })
  const keep = new Set(sourceEntries.map(entry => entry.name))
  for (const entry of await readdir(dest, { withFileTypes: true })) {
    if (!keep.has(entry.name)) await rm(join(dest, entry.name), { recursive: true, force: true })
  }
  for (const entry of sourceEntries) {
    if (!entry.isDirectory()) continue
    const from = join(source, entry.name)
    const to = join(dest, entry.name)
    const expected = new Set(
      (await readdir(from, { recursive: true })).map(name => name.replaceAll('\\', '/')),
    )
    const actual = await readdir(to, { recursive: true, withFileTypes: true }).catch(() => [])
    for (const item of actual) {
      if (!item.isFile()) continue
      const name = join(item.parentPath, item.name)
      if (!expected.has(relative(to, name).replaceAll('\\', '/'))) await rm(name, { force: true })
    }
  }
}

export async function syncSdk(source, website) {
  const dest = join(website, 'assets', 'downloads')
  const content = join(website, 'content', 'creator')
  await Promise.all([mkdir(content, { recursive: true }), mkdir(dest, { recursive: true })])
  for (const name of rootFiles) await cp(join(source, name), join(dest, name))
  for (const name of ['examples', ...packages.flatMap(id => [id, id + '.kltheme'])]) {
    await replace(join(source, name), join(dest, name))
  }
  await pruneSdkMirrors(source, dest)
  const guideSources = new Map()
  for (const file of await readdir(join(source, 'docs'))) {
    if (!/^\d{2}-.+\.md$/.test(file)) continue
    const text = await readFile(join(source, 'docs', file), 'utf8')
    const body = text
      .replace(/\]\(\.\.\//g, '](../assets/downloads/')
      .replace(/\]\((\d{2})-[^)]+\.md\)/g, '](./$1-sdk.md)')
    const mirror = file.slice(0, 2) + '-sdk.md'
    await writeFile(join(content, mirror), body)
    guideSources.set(mirror, 'theme-sdk/docs/' + file)
  }
  return guideSources
}
if (import.meta.main) {
  if (!process.argv[2]) throw Error('Pass the local theme-sdk directory')
  await syncSdk(resolve(process.argv[2]), fileURLToPath(new URL('../', import.meta.url)))
}
