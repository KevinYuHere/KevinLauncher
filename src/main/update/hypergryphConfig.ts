import { createDecipheriv } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { arknightsPath, missingPath } from './arknightsPaths'

/** Hypergryph launcher configuration cipher, documented by Hi3Helper.Plugin.Hypergryph@7ac7fdb. */
const CONFIG_KEY = Buffer.from([
  0xc0, 0xf3, 0x0e, 0x1c, 0xe7, 0x63, 0xbb, 0xc2, 0x1c, 0xc3, 0x55, 0xa3, 0x43, 0x03, 0xac, 0x50,
  0x39, 0x94, 0x44, 0xbf, 0xf6, 0x8c, 0x4a, 0x22, 0xaf, 0x39, 0x8c, 0x0a, 0x16, 0x6e, 0xe1, 0x43
])
const CONFIG_IV = Buffer.from([
  0x33, 0x46, 0x78, 0x61, 0x19, 0x27, 0x50, 0x64, 0x95, 0x01, 0x93, 0x72, 0x64, 0x60, 0x84, 0x00
])

export function decryptHypergryphConfig(buffer: Buffer): string {
  try {
    const decipher = createDecipheriv('aes-256-cbc', CONFIG_KEY, CONFIG_IV)
    return Buffer.concat([decipher.update(buffer), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

/** Arknights accepts encrypted config.ini at the installation root. */
export async function readArknightsVersion(gameDir: string): Promise<string> {
  const path = await arknightsPath(gameDir, 'config.ini')
  const raw = await fs.readFile(path).catch((error) => {
    if (missingPath(error)) return null
    throw error
  })
  if (!raw) return ''
  const match = /(?:^|\n)\s*version\s*=\s*([^\r\n]+)/i.exec(decryptHypergryphConfig(raw))
  return match?.[1].trim() ?? ''
}
