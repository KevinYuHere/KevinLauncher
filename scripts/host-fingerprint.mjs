import { createHash } from 'node:crypto'

/**
 * Host fingerprint helpers shared by the packaging hook and its pure tests.
 *
 * The published v3.1.0/v3.1.1 pins bind `hostSha256` to the exact raw bytes of
 * the host inventory. Hosted Windows checkouts materialize the same audited
 * text inputs with CRLF, while a local LF checkout hashes the identical files
 * with LF. The raw algorithm must therefore stay byte-for-byte unchanged; we
 * only add bounded, measured equivalents for the known text inputs so a new
 * client can keep the lightweight update path across that harmless difference.
 */

/** Consistent newline states derived from the same text input inventory. */
export const HOST_TEXT_ENDINGS = Object.freeze(['lf', 'crlf'])

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** Decode UTF-8 without accepting replacement characters or a stripped BOM. */
function decodeUtf8Exactly(bytes) {
  let text
  try {
    text = utf8.decode(bytes)
  } catch {
    throw new Error('文本输入不是有效的 UTF-8')
  }
  if (!Buffer.from(text, 'utf8').equals(bytes)) {
    throw new Error('文本输入无法无损还原为 UTF-8 字节')
  }
  return text
}

/**
 * Normalize CRLF sequences only. Lone CR characters are content, not a
 * CRLF-vs-LF difference, so they are preserved. Re-encoding is verified to be
 * lossless before the result can contribute a compatibility digest.
 */
export function convertTextNewlines(bytes, ending) {
  if (ending !== 'lf' && ending !== 'crlf') throw new Error('未知的换行风格：' + ending)
  const text = decodeUtf8Exactly(bytes)
  const lf = text.replace(/\r\n/g, '\n')
  const converted = ending === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf
  const encoded = Buffer.from(converted, 'utf8')
  if (decodeUtf8Exactly(encoded) !== converted) {
    throw new Error('换行归一化后文本无法无损还原')
  }
  return encoded
}

/**
 * The original `afterPack` host digest: decimal byte length + ':' + bytes for
 * every host input, then the NUL marker and the wallpaper inventory JSON.
 * Keeping this as one pure function makes the raw equality testable.
 */
export function sha256HostInputs(files, inventory) {
  const hash = createHash('sha256')
  for (const content of files) hash.update(String(content.length) + ':').update(content)
  hash.update('wallpaper-models\0').update(inventory)
  return hash.digest('hex')
}

/**
 * Compute the raw digest plus at most two alternatives: the same host text
 * inputs consistently as LF and consistently as CRLF. Binary host files and
 * wallpaper model bytes are copied unchanged, and the caller supplies an
 * inventory builder that reuses the already-measured model hashes.
 *
 * Invalid text input or an unmeasurable inventory variant contributes no
 * alternative; it never changes or relaxes the raw digest.
 *
 * @param {{
 *   files: Buffer[],
 *   textIndexes: Set<number> | number[],
 *   inventory: string,
 *   inventoryForEnding?: (ending: 'lf' | 'crlf') => string
 * }} input
 * @returns {{ hostSha256: string, hostSha256Alternates: string[] }}
 */
export function computeHostCompatibility({ files, textIndexes, inventory, inventoryForEnding }) {
  const hostSha256 = sha256HostInputs(files, inventory)
  const text = textIndexes instanceof Set ? textIndexes : new Set(textIndexes)
  const alternates = []
  for (const ending of HOST_TEXT_ENDINGS) {
    try {
      const variantFiles = files.map((content, index) =>
        text.has(index) ? convertTextNewlines(content, ending) : content)
      const variantInventory = inventoryForEnding ? inventoryForEnding(ending) : inventory
      if (typeof variantInventory !== 'string') throw new Error('壁纸清单变体无效')
      const digest = sha256HostInputs(variantFiles, variantInventory)
      if (digest !== hostSha256 && !alternates.includes(digest)) alternates.push(digest)
    } catch {
      // Only measured, lossless variants are published. A malformed text input
      // or license must not turn into a compatibility allowance.
    }
  }
  return { hostSha256, hostSha256Alternates: alternates }
}
