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

/**
 * Released v3.1.2 hashed the Kevin HUD helper sources as part of the host
 * inventory even though those sources build application-owned payload under
 * `app-<version>/out/native`. The published full fingerprints therefore cannot
 * be recomputed after a HUD-only source change.
 *
 * `sharedSha256` is the same length-prefixed serialization with every
 * application-owned HUD source removed. A build may reuse the published v3.1.2
 * full fingerprint only while its own shared subset is byte-identical to this
 * baseline. A changed loader, runtime entry, native helper build script,
 * installer input or wallpaper model changes the shared digest and disables the
 * projection; HUD helper sources are the only inputs that may differ.
 *
 * The full values are the published v3.1.2 canonical-CRLF and LF host
 * fingerprints. The shared values and the equivalence are independently
 * recomputed from tag v3.1.2 by `tests/windowsHostFingerprint.test.ts`. The
 * non-HUD input order is part of the serialization, so reordering or adding a
 * shared input disables the projection instead of silently changing it.
 */
export const LEGACY_HOST_BASELINE = Object.freeze({
  version: '3.1.2',
  appOwnedFiles: Object.freeze([
    'scripts/kevin-hud/build.mjs',
    'scripts/kevin-hud/KevinHud.cs'
  ]),
  fullSha256: Object.freeze({
    lf: 'e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2',
    crlf: '088525b4932ea477358567032534dd4316301e3bd1953dc64c57733d78d795c4'
  }),
  sharedSha256: Object.freeze({
    lf: 'c0fbae3782c4c1a77c7e3d410cc97815852a5e6d95f6849614d582b99533324e',
    crlf: '5f9a29dd734deb5935bee0480da74e21c24243080155cfe0c75d9d140e2f673a'
  })
})

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const isSha256 = value => typeof value === 'string' && /^[\da-f]{64}$/i.test(value)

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
 * Project a build onto a published legacy host only when every non-excluded
 * host input is byte-identical to that release's shared subset.
 *
 * The excluded inputs are application-owned HUD helper sources. They still
 * participate in the current full digest, but they cannot invalidate the
 * shared-host compatibility proof: the full legacy digest already pins the
 * HUD helper bytes that were current when it was published.
 */
function projectLegacyHost({ files, text, inventory, inventoryForEnding, legacy }) {
  const baseline = legacy?.baseline
  if (!baseline || typeof baseline.version !== 'string' || !baseline.version) {
    throw new Error('宿主兼容基线无效')
  }
  for (const group of ['fullSha256', 'sharedSha256']) {
    for (const ending of HOST_TEXT_ENDINGS) {
      if (!isSha256(baseline[group]?.[ending])) throw new Error('宿主兼容基线无效')
    }
  }
  const excluded = legacy.excludedIndexes instanceof Set
    ? legacy.excludedIndexes
    : new Set(legacy.excludedIndexes)
  if (!excluded.size) throw new Error('宿主兼容排除项为空')
  for (const index of excluded) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= files.length || !text.has(index)) {
      throw new Error('宿主兼容排除项无效')
    }
  }

  const sharedDigest = (entries, value) =>
    sha256HostInputs(entries.filter((_, index) => !excluded.has(index)), value)
  const rawShared = sharedDigest(files, inventory)
  const rawEnding = HOST_TEXT_ENDINGS.find(ending =>
    rawShared === baseline.sharedSha256[ending].toLowerCase())
  if (!rawEnding) return null

  const primary = baseline.fullSha256[rawEnding].toLowerCase()
  const alternates = []
  for (const ending of HOST_TEXT_ENDINGS) {
    if (ending === rawEnding) continue
    try {
      const variantFiles = files.map((content, index) =>
        text.has(index) ? convertTextNewlines(content, ending) : content)
      const variantInventory = inventoryForEnding ? inventoryForEnding(ending) : inventory
      if (typeof variantInventory !== 'string') throw new Error('壁纸清单变体无效')
      if (sharedDigest(variantFiles, variantInventory) !== baseline.sharedSha256[ending].toLowerCase()) {
        continue
      }
      const digest = baseline.fullSha256[ending].toLowerCase()
      if (digest !== primary && !alternates.includes(digest)) alternates.push(digest)
    } catch {
      // Only a losslessly measured, matching newline variant may be published.
    }
  }
  return { hostSha256: primary, hostSha256Alternates: alternates, legacyProjection: baseline.version }
}

/**
 * Compute the raw digest plus at most two alternatives: the same host text
 * inputs consistently as LF and consistently as CRLF. Binary host files and
 * wallpaper model bytes are copied unchanged, and the caller supplies an
 * inventory builder that reuses the already-measured model hashes.
 *
 * A caller may pass a `legacy` baseline with `excludedIndexes` for
 * application-owned inputs. If and only if the remaining shared inputs match
 * the pinned baseline, the published legacy full digest becomes the primary
 * fingerprint and its measured newline equivalent becomes the alternate.
 * Otherwise the normal raw/current calculation applies.
 *
 * Invalid text input or an unmeasurable inventory variant contributes no
 * alternative; it never changes or relaxes the raw digest.
 *
 * @param {{
 *   files: Buffer[],
 *   textIndexes: Set<number> | number[],
 *   inventory: string,
 *   inventoryForEnding?: (ending: 'lf' | 'crlf') => string,
 *   legacy?: {
 *     excludedIndexes: Set<number> | number[],
 *     baseline: {
 *       version: string,
 *       appOwnedFiles: readonly string[],
 *       fullSha256: { lf: string, crlf: string },
 *       sharedSha256: { lf: string, crlf: string }
 *     }
 *   }
 * }} input
 * @returns {{ hostSha256: string, hostSha256Alternates: string[], legacyProjection?: string }}
 */
export function computeHostCompatibility({ files, textIndexes, inventory, inventoryForEnding, legacy }) {
  const hostSha256 = sha256HostInputs(files, inventory)
  const text = textIndexes instanceof Set ? textIndexes : new Set(textIndexes)
  if (legacy) {
    const projected = projectLegacyHost({ files, text, inventory, inventoryForEnding, legacy })
    if (projected) return projected
  }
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
