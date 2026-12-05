import type { GachaGame } from '@shared/types'

/**
 * Games added after the original miHoYo / Arknights gacha module.
 *
 * These ids are the stable internal ids used everywhere (app.addonId, stored
 * `GachaRecord.game`, IPC and the renderer). They deliberately do not inherit
 * any miHoYo rarity, endpoint, UIGF or pity assumption: the metadata below only
 * records what a documented import format actually supplies.
 */
export const NEW_GACHA_GAME_IDS = ['petitplanet', 'endfield', 'nte'] as const
export type NewGachaGame = (typeof NEW_GACHA_GAME_IDS)[number]

export interface NewGamePoolType {
  /** Display label for the independent pool/currency category. */
  label: string
  /** Stable isolation key; categories never share counters or groups. */
  currency: string
}

export interface NewGameMeta {
  id: NewGachaGame
  name: string
  /** Highest rarity that the documented source format can carry; 0 = unknown scale. */
  topRank: number
  /**
   * A second rarity is not claimed unless the source documents it. A `null`
   * value stops the shared index from inventing a second-tier pity window.
   */
  secondRank: number | null
  /** Whether a first-party pity/pool-sharing contract is implemented here. */
  pitySupported: boolean
  /** Independent pool categories (also the currency boundary). */
  poolTypes: Record<string, NewGamePoolType>
  /** Honest, user-facing description of what can be imported. */
  sourceHint: string
  importKind: 'manual' | 'endfield' | 'nte'
}

export const NEW_GAMES: Record<NewGachaGame, NewGameMeta> = {
  petitplanet: {
    id: 'petitplanet',
    name: '星布谷地',
    topRank: 0,
    secondRank: null,
    pitySupported: false,
    poolTypes: {},
    sourceHint:
      '暂未核实「星海唤舟」官方个人记录读取方式。可导入本机手动记录 JSON；不猜测 UID、星级或保底。',
    importKind: 'manual'
  },
  endfield: {
    id: 'endfield',
    name: '明日方舟：终末地',
    topRank: 6,
    secondRank: 5,
    // Verified from the official in-game rules (see endfieldStats.ts).
    pitySupported: true,
    poolTypes: {
      character: { label: '角色寻访', currency: 'character' },
      weapon: { label: '武库申领', currency: 'weapon' }
    },
    sourceHint:
      '只导入玩家自行选择的文件（endgacha.kwer.top 校验／纯寻访 JSON、EndfieldGachaHelper JSON）；角色寻访与武库申领分开计数，不抓取登录凭证。',
    importKind: 'endfield'
  },
  nte: {
    id: 'nte',
    name: '异环',
    topRank: 5,
    secondRank: null,
    pitySupported: false,
    poolTypes: {
      monopoly: { label: '棋盘研募', currency: 'board' },
      fork: { label: '弧盘研募', currency: 'arc' }
    },
    sourceHint:
      '只导入玩家自行选择的 nte-gacha-export 2.1 JSON；不抓包、不读取登录凭证。文件不含 UID 时保留为未记录 UID。',
    importKind: 'nte'
  }
}

const NEW_GAME_SET = new Set<string>(NEW_GACHA_GAME_IDS)
const GACHA_GAME_SET = new Set<string>(['genshin', 'starrail', 'zzz', 'arknights', ...NEW_GACHA_GAME_IDS])
const MIHOYO_GAME_SET = new Set<string>(['genshin', 'starrail', 'zzz'])

export function isNewGachaGame(value: unknown): value is NewGachaGame {
  return typeof value === 'string' && NEW_GAME_SET.has(value)
}

/** Games with a complete gacha path in this launcher (Aknight included). */
export function isGachaGameId(value: unknown): value is GachaGame {
  return typeof value === 'string' && GACHA_GAME_SET.has(value)
}

export function isMiHoYoGameId(value: unknown): value is 'genshin' | 'starrail' | 'zzz' {
  return typeof value === 'string' && MIHOYO_GAME_SET.has(value)
}

/** Narrow a stable new-game id to the shared record type without string unions leaking. */
export function asGachaGame(game: NewGachaGame): GachaGame {
  return game as GachaGame
}

export function newGameMeta(game: unknown): NewGameMeta | undefined {
  return isNewGachaGame(game) ? NEW_GAMES[game] : undefined
}

/** True when a documented pity/pool-sharing contract exists for this game. */
export function hasVerifiedPity(game: unknown): boolean {
  return !isNewGachaGame(game)
}

export function newGamePoolLabel(game: unknown, category: string | undefined): string {
  if (!category) return ''
  return newGameMeta(game)?.poolTypes[category]?.label ?? category
}
