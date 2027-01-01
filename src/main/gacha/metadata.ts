import type { GachaGame } from '@shared/types'
import { isNewGachaGame, isMiHoYoGameId, NEW_GAMES } from './newGames'

/**
 * Volatile per-game metadata (endpoints, banner ids, rarity scale, cache paths).
 * Kept in one place so upstream/official API changes are a one-file edit.
 */

export interface GachaTypeDef {
  type: string
  name: string
  /** A second display pool may share the same API result. */
  displayOnly?: boolean
}

export type MiHoYoGame = 'genshin' | 'starrail' | 'zzz'

interface HistoryEndpoints {
  main: string
  aliases?: string[]
}

export interface MiHoYoMeta {
  gameCode: string
  history: { cn: HistoryEndpoints; overseas: HistoryEndpoints }
  /** Highest rarity value as reported by the API. */
  topRank: number
  /** Second highest rarity value (shown by all these games). */
  secondRank: number
  /** Banner types to query + their display names. */
  gachaTypes: GachaTypeDef[]
  /** ZZZ needs `real_gacha_type` instead of `gacha_type`. */
  realGachaType?: boolean
  /** `<gameDir>\<dir>` — folders (under the game dir) that hold the web caches. */
  webCacheDirs: string[]
  /** URL prefixes written to the cache file (CN then global). */
  urlPrefixes: string[]
}

export const MIHOYO: Record<MiHoYoGame, MiHoYoMeta> = {
  genshin: {
    gameCode: 'hk4e',
    history: {
      cn: {
        main: 'https://public-operation-hk4e.mihoyo.com/gacha_info/api/getGachaLog',
        aliases: ['https://hk4e-api.mihoyo.com/event/gacha_info/api/getGachaLog']
      },
      overseas: {
        main: 'https://public-operation-hk4e-sg.hoyoverse.com/gacha_info/api/getGachaLog'
      }
    },
    topRank: 5,
    secondRank: 4,
    gachaTypes: [
      { type: '100', name: '新手祈愿' },
      { type: '200', name: '常驻祈愿' },
      { type: '301', name: '角色活动祈愿' },
      // These two character banners share one history query.
      { type: '400', name: '角色活动祈愿-2', displayOnly: true },
      { type: '302', name: '武器活动祈愿' },
      { type: '500', name: '集录 / 溯光祈愿' }
    ],
    webCacheDirs: ['YuanShen_Data/webCaches', 'GenshinImpact_Data/webCaches'],
    urlPrefixes: [
      'https://webstatic.mihoyo.com/hk4e/event/e20190909gacha',
      'https://gs.hoyoverse.com/genshin/event/e20190909gacha'
    ]
  },
  starrail: {
    gameCode: 'hkrpg',
    history: {
      cn: {
        main: 'https://public-operation-hkrpg.mihoyo.com/common/hkrpg_gacha_record/api/getGachaLog',
        aliases: ['https://public-operation-hkrpg.mihoyo.com/common/gacha_record/api/getGachaLog']
      },
      overseas: {
        main: 'https://public-operation-hkrpg-sg.hoyoverse.com/common/gacha_record/api/getGachaLog',
        aliases: ['https://public-operation-hkrpg-sg.hoyoverse.com/common/hkrpg_gacha_record/api/getGachaLog']
      }
    },
    topRank: 5,
    secondRank: 4,
    gachaTypes: [
      { type: '1', name: '群星跃迁' },
      { type: '2', name: '始发跃迁' },
      { type: '11', name: '角色活动跃迁' },
      { type: '12', name: '光锥活动跃迁' },
      { type: '21', name: '角色联动跃迁' },
      { type: '22', name: '光锥联动跃迁' }
    ],
    webCacheDirs: ['StarRail_Data/webCaches'],
    urlPrefixes: [
      'https://webstatic.mihoyo.com/hkrpg/event/e20211215gacha',
      'https://gs.hoyoverse.com/hkrpg/event/e20211215gacha'
    ]
  },
  zzz: {
    gameCode: 'nap',
    history: {
      cn: { main: 'https://public-operation-nap.mihoyo.com/common/gacha_record/api/getGachaLog' },
      overseas: { main: 'https://public-operation-common-sg.hoyoverse.com/common/gacha_record/api/getGachaLog' }
    },
    // ZZZ reports S=4, A=3, B=2.
    topRank: 4,
    secondRank: 3,
    realGachaType: true,
    gachaTypes: [
      { type: '1', name: '常驻频段' },
      { type: '2', name: '独家频段' },
      { type: '3', name: '音擎频段' },
      { type: '5', name: '邦布频段' },
      { type: '102', name: '独家重映' },
      { type: '103', name: '音擎回响' }
    ],
    webCacheDirs: ['ZenlessZoneZero_Data/webCaches'],
    urlPrefixes: [
      'https://webstatic.mihoyo.com/nap/event/e20230424gacha',
      'https://gs.hoyoverse.com/nap/event/e20230424gacha'
    ]
  }
}

export interface HypergryphMeta {
  appCode: string
  asBase: string
  bindingBase: string
  akBase: string
  /** Arknights rarity is 0-indexed (6★ == 5, 5★ == 4). */
  topRank: number
  secondRank: number
}

export const HYPERGRYPH: HypergryphMeta = {
  appCode: 'be36d44aa36bfb5b',
  asBase: 'https://as.hypergryph.com',
  bindingBase: 'https://binding-api-account-prod.hypergryph.com',
  akBase: 'https://ak.hypergryph.com',
  topRank: 5,
  secondRank: 4
}

export function isMiHoYoGame(game: unknown): game is MiHoYoGame {
  return isMiHoYoGameId(game)
}

/** Highest rarity that may be stored for a game; 0/unknown sources keep `rankType: 0`. */
export function maxRankFor(game: GachaGame): number {
  if (game === 'arknights') return HYPERGRYPH.topRank
  const id = game as string
  if (isNewGachaGame(id)) {
    const meta = NEW_GAMES[id]
    // Petit Planet has no published rarity scale: accept only a bounded raw
    // value so a malformed file cannot create absurd display data.
    return meta.topRank > 0 ? meta.topRank : 99
  }
  return MIHOYO[game as MiHoYoGame].topRank
}

export function topRankFor(game: GachaGame): number {
  if (game === 'arknights') return HYPERGRYPH.topRank
  const id = game as string
  if (isNewGachaGame(id)) return NEW_GAMES[id].topRank
  return MIHOYO[game as MiHoYoGame].topRank
}

export function secondRankFor(game: GachaGame): number | null {
  if (game === 'arknights') return HYPERGRYPH.secondRank
  const id = game as string
  if (isNewGachaGame(id)) return NEW_GAMES[id].secondRank
  return MIHOYO[game as MiHoYoGame].secondRank
}

/** Human-readable rarity label (differs per game). */
export function displayRank(game: GachaGame, rank: number): string {
  if (game === 'arknights') return `${rank + 1}★`
  if (game === 'zzz') return rank >= 4 ? 'S' : rank === 3 ? 'A' : 'B'
  if (isNewGachaGame(game as string)) return rank > 0 ? `${rank}★` : '—'
  return `${rank}★`
}

export function bannerName(game: GachaGame, type: string): string {
  if (game === 'arknights') return type
  const id = game as string
  if (isNewGachaGame(id)) {
    return NEW_GAMES[id].poolTypes[type]?.label ?? type
  }
  return MIHOYO[game as MiHoYoGame].gachaTypes.find((t) => t.type === type)?.name ?? type
}

/**
 * Which banner group shares pity. Records in the same group are counted
 * together when computing "pulls since last item of this rarity".
 *
 * - miHoYo games: pity is shared per banner type (character / weapon / standard
 *   / beginner / ... are independent; all banners of the same type share).
 * - Arknights: all standard (`normal`) banners share pity; every limited
 *   banner is independent (pity resets between different limited banners), so
 *   limited records are grouped by their specific pool.
 * - petitplanet / endfield / nte: no official pity-sharing contract is known.
 *   Each imported pool and each pool category is kept separate; the index
 *   reports pity as unknown instead of assuming a shared counter.
 */
export function poolGroup(game: GachaGame, gachaType: string, poolId?: string, uigfType?: string): string {
  if (game === 'arknights') {
    return gachaType === 'normal' ? 'normal' : poolId ?? gachaType
  }
  const id = game as string
  if (isNewGachaGame(id)) {
    const pool = poolId?.trim() || gachaType
    // The category is part of the group so character/weapon (Endfield) and
    // board/arc (NTE) can never collapse into one counter.
    return `${gachaType}\u0000${pool}`
  }
  if (game === 'genshin') {
    if (gachaType === '301' || gachaType === '400') return '301'
    return uigfType ?? gachaType
  }
  return gachaType
}

export function poolName(game: GachaGame, group: string, latestBanner?: string): string {
  if (game === 'arknights') return group === 'normal' ? '标准寻访' : latestBanner ?? group
  const id = game as string
  if (isNewGachaGame(id)) {
    if (latestBanner?.trim()) return latestBanner
    const category = group.split('\u0000')[0]
    return NEW_GAMES[id].poolTypes[category]?.label ?? group
  }
  return bannerName(game, group)
}
