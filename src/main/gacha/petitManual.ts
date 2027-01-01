import type { GachaRecord } from '@shared/types'
import { normalizePetitManualSubmission } from '@shared/petitManual'
import { decodeNewGameArchive } from './newGameFormats'

/**
 * Build records for the Petit Planet manual-entry path.
 *
 * There is no official Petit Planet personal-history API or documented export
 * format to consult (checked 2026-12-02; see docs/GAME-ADAPTER-REFERENCES.md
 * §4.1). This function therefore accepts only rows supplied by the player and
 * hands them to the existing manual-archive decoder; it never reads a file, a
 * credential or a network response.
 *
 * Record ids stay deterministic for identical rows in identical order, which
 * is what makes retrying the same confirmed preview idempotent while keeping
 * two distinct same-second pulls. A count of one is omitted so entries written
 * here line up with the existing no-count manual JSON form.
 */
export function buildPetitManualRecords(appId: string, input: unknown): GachaRecord[] {
  const normalized = normalizePetitManualSubmission(input)
  if (!normalized.ok) throw new Error(normalized.error)
  const { uid, rows } = normalized.value
  const records = decodeNewGameArchive({
    format: 'kevinlauncher-gacha-manual',
    version: 1,
    game: 'petitplanet',
    uid,
    records: rows.map((row) => ({
      time: row.time,
      pool: row.poolName,
      name: row.itemName,
      ...(row.uid === undefined ? {} : { uid: row.uid }),
      ...(row.category === undefined ? {} : { category: row.category }),
      ...(row.rarity === undefined ? { rarity: null } : { rarity: row.rarity }),
      ...(row.count === undefined || row.count === 1 ? {} : { count: row.count })
    }))
  }, appId, 'petitplanet')
  if (!records) throw new Error('无法生成星布谷地手动记录')
  return records
}
