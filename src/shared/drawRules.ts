// Independent parameter definitions. Community estimates, not account state or official promises.
// Reference: OneBST/GGanalysis game mechanics notes at 6cde240, December 2026.
export interface DrawRule {
  id: string
  name: string
  types: string[]
  hard: number
  rate: number
  soft: number
  step: number
  up: number
  note: string
  cost?: number
  firstOnly?: boolean
  progressLimit?: number
  unit?: string
  bundleCost?: number
  /** Direct hit before drawing from the remaining random branch in Star Rail. */
  railDirect?: number
}
const character = { hard: 90, rate: 0.6, soft: 74, step: 6 }
const invocation = { types: ['302'], hard: 80, rate: .7, soft: 63, step: 7, up: 37.5 }
const zWeapon = { hard: 80, rate: 1, soft: 65, step: 6 }
const lightCone = { hard: 80, rate: 0.8, soft: 66, step: 7 }
const headhunt = { hard: 99, rate: 2, soft: 51, step: 2, cost: 600, types: [] }
const recruit = { hard: 80, rate: 0.8, soft: 66, step: 5, cost: 500, types: [] }
const anyGold = (type: string, name = '常驻 · 任意五星'): DrawRule =>
  ({ ...character, id: 'standard', types: [type], name, up: 100, note: '仅计算任意最高品级，不推断指定物品。按已结束新手福利计算。' })
const replay = '独立继承常规进度。首个自选福利优先，保留常规大保底。八折十连按 8 张支付，之后按单抽计。'
const rail = '随机组含 UP 时按八选一估算。两种方式获得 UP 都会重置大保底，请按当期跃迁详情核对。'
const rules: Record<string, DrawRule[]> = {
  genshin: [
    { ...character, id: 'radiance', name: '角色活动 · 捕获明光', types: ['301', '400'], up: 50,
      note: '角色活动祈愿与角色活动祈愿-2 共享垫抽和大保底。明光按一棵平衡树的统计模型跨期递推，普通命中减 2，歪加 3，触发明光回到 3，大保底不改变计数。官方另有连续三次靠大保底拿到 UP 后，下一金必触发明光的保障。' },
    { ...invocation, id: 'ep', name: '神铸定轨 · 指定武器',
      note: '按 5.0 起同一期内持续定轨同一把武器计算。歪到另一把 UP 和歪到常驻都会获得 1 点命定值。换期、取消或改选清零，保留武器池垫抽和 UP 组保底。' },
    { ...character, id: 'chronicle', name: '集录 / 溯光 · 指定目标', types: ['500'], up: 50,
      note: '两类祈愿共享垫抽。无捕获明光。改选或换期清除命定值，未中目标时下一金必得。' },
    anyGold('200'),
    { id:'novice', name:'初行者推荐 · 任意五星', types:[], hard:20, rate:.6, soft:20, step:0, up:100,
      firstOnly:true, progressLimit:10, bundleCost:8,
      note:'只有两轮八折十连。五星按每抽独立 0.6% 近似，不保五星。填已完成的抽数 0 或 10，不含诺艾尔保障的额外收益。' },
    { ...invocation, id:'unbound', name:'神铸赋形 · 未定轨指定一把',
      note:'未定轨不能积累命定值。常规五星中目标占 37.5%，另一把 UP 占 37.5%，非 UP 占 25%。出非 UP 后下一金在两把 UP 中各占一半。指定一把无固定上限。' }
  ],
  starrail: [
    { ...character, id: 'actor', name: '角色活动跃迁', types: ['11'], up: 56.25, railDirect: 50, note: '50% 直出。' + rail },
    { ...lightCone, id: 'weapon', name: '光锥活动跃迁', types: ['12'], up: 78.125, railDirect: 75, note: '75% 直出。' + rail },
    { ...character, id: 'crossover', name: '角色联动跃迁', types: ['21'], up: 50, railDirect: 50, note: '联动独立计数，默认只计 50% 直出。' + rail },
    { ...lightCone, id: 'crossoverCone', name: '光锥联动跃迁', types: ['22'], up: 75, railDirect: 75, note: '联动光锥独立计数，默认只计 75% 直出。' + rail },
    anyGold('1'),
    { id:'departure', name:'始发跃迁 · 首位五星', types:[], hard:50, rate:.6, soft:50, step:0, up:100,
      firstOnly:true, progressLimit:40, bundleCost:8,
      note:'仅适用于还没有抽到首位五星时。前 50 抽保一名五星，按基础概率 0.6% 估算，十连消耗 8 张星轨通票。' }
  ],
  zzz: [
    { ...character, id: 'actor', name: '独家频段', types: ['2'], up: 50, note: '限定代理人，未中则下个 S 级必为目标。' },
    { ...zWeapon, id: 'weapon', name: '音擎频段', types: ['3'], up: 75, note: '限定音擎独立计数，未中则下个 S 级必为目标。' },
    { ...zWeapon, id: 'bangboo', name: '邦布频段', types: ['5'], up: 100, cost: 1, note: '以邦布券计，自选目标必得。' },
    { ...character, id: 'replay', name: '独家重映', types: ['102'], up: 50, note: replay },
    { ...zWeapon, id: 'echo', name: '音擎回响', types: ['103'], up: 75, note: replay },
    { ...anyGold('1', '常驻 · 任意 S 级'), note:'适用于首个 S 级之后。前五次十连的剩余折扣可单独设置，单抽按原价计算。' },
    { id:'stableFirst', name:'常驻新手期 · 首位 S 级', types:[], hard:50, rate:.6, soft:50, step:0, up:100,
      firstOnly:true, progressLimit:49, unit:'张票',
      note:'仅限常驻尚未获得首个 S 级时。前 50 抽内必得 S 级代理人。前五次十连各消耗 8 个原装母带，单抽不享受折扣。' }
  ],
  arknights: [
    { ...headhunt, id: 'single', name: '限时标准 · 首个单 UP', up: 50, firstOnly: true, progressLimit: 150,
      note: '只计算选调未兑现的本期首位 UP。连续 150 抽未获得后，下一个六星必得。标准系列共享六星垫抽，请手动核对。' },
    { ...headhunt, id: 'limited', name: '限定寻访 · 首个当期限定', up: 35, firstOnly: true, progressLimit: 299,
      note: '当期限定占六星 35%，本池累计 300 抽赠送一次。按尚未领赠送计算，不计商店兑换。' },
    { ...headhunt, id: 'anySix', name: '标准 / 中坚 · 任意六星', up: 100, note: '两类水位独立，请填所在系列的六星进度。' },
    { ...headhunt, id:'double', name:'常驻标准 / 中坚双 UP · 指定一位', up:25, firstOnly:true, progressLimit:300,
      note:'按本期尚未获得指定目标计算。满 150 抽后的首个六星为两名 UP 之一，满 300 抽后的次档给另一人。累计不随自然出货清零。标准与中坚水位分开。' },
    { ...headhunt, id:'rookie', name:'新人特惠 · 首位六星', hard:10, soft:10, step:0, cost:380, up:100, firstOnly:true,
      note:'按尚未获得六星的首十抽估算，含教程，六星另计水位。' }
  ],
  endfield: [
    { ...recruit, id: 'permit', name: '特许寻访 · 首位 UP', up: 50, firstOnly: true, progressLimit: 119,
      note: '按首份 120 抽保障仍有效计算。满 30 抽的加急十连单独结算，不占常规进度。未用的加急十连优先用完。' },
    { ...recruit, id: 'rebuild', name: '重构寻访 · 首位 UP', up: 50, firstOnly: true, progressLimit: 119,
      note: '同名重构池继承 120 抽保障和 30、60、90 抽的加急十连。六星垫抽跨重构池。未用的加急十连优先用完。' },
    { ...recruit, id: 'joint', name: '辉光庆典 · 首位指定干员', up: 25, firstOnly: true, progressLimit:119,
      note: '仅按 2026 年 5 月的辉光庆典计算。六星独立计数，四名候选按等概率估算。满 30 抽有一次独立加急十连，满 120 抽主动使用自选凭证补齐目标。' },
    { id: 'arsenal', name: '武库申领 · 首把 UP', up: 25, types: [], hard: 40, rate: 4, soft: 40, step: 0, cost: 1980,
      firstOnly: true, progressLimit: 79, unit: '次申领', note: '仅限首把 UP 保障仍有效的武库。按每次 10 件、1980 配额整次支付。每 4 次保六星，前 8 次保首把 UP。按次估算时，若整批 10 件都未出六星，在保底批补一个六星。逐件模式按社区的 40 / 80 件近似。重构申领的同名累计和当期六星进度须分开填写。' },
    { ...recruit, id: 'anySix', name: '基础寻访 · 任意六星', up: 100, note: '基础池独立计数，不计 300 抽自选。' },
    { ...recruit, id:'voyage', name:'启程寻访 · 首位六星', hard:40, soft:40, step:0, cost:1, up:100, firstOnly:true,
      progressLimit:30, bundleCost:1, unit:'张十连券',
      note:'仅适用于尚未获得六星时。按每抽 0.8% 近似，40 抽内必得六星，以整张启程十连券结算。' }
  ],
  nte: [
    { id: 'board', name: '限定棋盘 · 首个 S 级', types: [], rate: 0, soft: 90, step: 0, hard: 90, up: 100, firstOnly: true,
      note: '按 GGanalysis 保留的测试服格子数据估算，正式服格子概率可能不同。0 为起点，主环 1–54，右支路 55–63，左支路 64–72。第 71 抽变格，第 90 抽原地保底。' },
    { id: 'standardBoard', name: '常驻棋盘 · 任意 S 级角色', types: [], rate: 0, soft: 90, step: 0, hard: 90, up: 100, firstOnly: true,
      note: '采用与限定相同的测试服棋盘估算，保底分开。0 为起点，主环 1–54，右支路 55–63，左支路 64–72。首次累计 50 次的自选开启时计作达成，领取不重置棋盘。' },
    { id: 'arc', name: '限定弧盘 · UP', types: [], rate: 3, soft: 60, step: 0, hard: 60, up: 25, progressLimit: 79,
      unit: '次研募', cost: 1600, note: '限定特刊之间共享保底，至多 6 次研募出 S 级、8 次出 UP。按一棵平衡树的 60 / 80 件双计数模型估算，出 UP 同时重置，可在同一十连内出多份。每 10 把三重钥匙可研募一次，剩余钥匙可与环石合用。' }
  ]
}

const petit = { types:[], rate:7, hard:10, soft:10, step:0, up:100, cost:1, unit:'次' }
rules.petitplanet = [
  { ...petit, id:'dreamseeker', name:'星海唤舟 · 套装部件（国际服）',
    note:'仅按国际服 Dreamseeker 服装池公示估算。10 次内获得任意套装部件，重复也计入，不保证指定物品或全套。请核对所在服务器和活动。' },
  { ...petit, id:'floradise', name:'星海唤舟 · 主题家具（国际服）',
    note:'仅按国际服 Floradise 家具池公示估算。10 次内获得任意 Miracle 或 Stellar 家具，重复也计入。按本池实际进度填写，勿与服装池混算。' }
]

export const drawRules = (game: string): DrawRule[] => Object.hasOwn(rules, game) ? rules[game] : []
const presets = Object.values(rules).flat()
type RuleIdentity = Pick<DrawRule,'hard'|'rate'|'step'|'soft'|'up'|'cost'> & { rule: string; discountTens?: number }
/** Two games may use the same short ID for different pity tables. */
export function findDrawRule(p: RuleIdentity, game?: string) {
  return (game ? drawRules(game) : presets).find(r =>
    r.id === p.rule && r.hard === p.hard && r.rate === p.rate && r.soft === p.soft && r.step === p.step &&
    r.up === p.up && (r.cost ?? 160) === p.cost)
}
export function matchesDrawRule(p: RuleIdentity, game?: string) {
  if (game && game !== 'zzz' && p.rule !== 'standardBoard' && p.discountTens !== undefined) return false
  return p.rule === 'manual' || !!findDrawRule(p, game)
}
/** Only identical resource names can carry over when switching models. */
export function drawResources(game: string, id: string) {
  const standard = ['standard','novice','departure','stableFirst'].includes(id)
  if (id === 'manual') return ['货币','抽']
  switch (game) {
    case 'genshin': return ['原石', standard ? '相遇之缘' : '纠缠之缘']
    case 'starrail': return ['星琼', standard ? '星轨通票' : '星轨专票']
    case 'zzz': return id === 'bangboo' ? ['邦布券','邦布券'] : ['菲林', standard ? '原装母带' : '加密母带']
    case 'arknights': return ['合成玉','本池凭证']
    case 'nte': return ['环石',id === 'arc' ? '整次研募' : id === 'standardBoard' ? '捏造骰子' : '质实骰子']
    case 'endfield': return id === 'arsenal' ? ['武库配额','整次申领'] : id === 'voyage'
      ? ['启程十连券','启程十连券'] : ['嵌晶玉','本池凭证']
    case 'petitplanet': return ['唤舟道具','唤舟道具']
    default: return ['货币','抽']
  }
}

export function featuredPercent(p: RuleIdentity & { randomUp?: boolean }, rule = findDrawRule(p)) {
  if (rule?.railDirect === undefined || p.randomUp === undefined) return p.up
  return rule.railDirect + (p.randomUp ? (100 - rule.railDirect) / 8 : 0)
}
export const isReplay = (id: string) => id === 'replay' || id === 'echo'
export const hasFate = (id: string) => id === 'ep' || id === 'chronicle'
export const weaponEvent = (id: string) => id === 'ep' || id === 'unbound'
export const weaponTableEnd = 77
export const targetWeaponChance = (groupUp: boolean, fate: boolean) => fate ? 1 : groupUp ? .5 : .375
export const urgentEarned = (rule: string, progress: number) =>
  Math.min(rule === 'permit' || rule === 'joint' ? 1 : rule === 'rebuild' ? 3 : 0, Math.floor(progress / 30))
export const discountLimit = (rule: string, progress: number) =>
  rule === 'stableFirst' ? Math.ceil((50 - progress) / 10) : rule === 'standard' || rule === 'standardBoard' ? 5 : 0
export function discountCount(p: { rule: string; discount: boolean; progress: number; discountTens?: number }) {
  if (isReplay(p.rule)) return Number(p.discount)
  return p.discountTens ?? (p.rule === 'stableFirst' ? Math.floor((50 - p.progress) / 10) : 0)
}
/** When only this pool was used, the last six-star is at progress - pity. */
export function firstAwardUsed(p: { progress: number; pity: number; groupUp: boolean; sharedPity?: boolean }) {
  return p.progress > 150 && (p.groupUp || (!p.sharedPity && p.progress - p.pity > 150))
}
export const isBoard = (id: string) => id === 'board' || id === 'standardBoard'
export const smallPityUpChance = (points: number) => (1 + radianceChance(points)) / 2
export const radianceChance = (points: number) => points >= 9 ? 1 : [0, 0, 0, 0, 0, 0, .01, .05, .25][points]

// The public streak guarantee is separate from the empirical hidden score.
// Only count completed featured drops. A currently pending guarantee has not paid out.
export function confirmedStreak(initial: number, events: readonly GoldEvent[]) {
  return events.reduce((n, event) => event === 'guaranteed' ? Math.min(3, n + 1) : event === 'miss' ? n : 0, initial)
}
export function publicGoldLimit(copies: number, guaranteed: boolean, streak?: number) {
  const forcedRadiance = streak === undefined ? 0 : Math.floor((copies + streak) / 4)
  return 2 * copies - Number(guaranteed) - forcedRadiance
}

export type GoldEvent = 'win' | 'miss' | 'radiance' | 'guaranteed'
export interface RadianceState { radiance: number; guaranteed: boolean }

/** A guaranteed gold consumes the guarantee without changing the hidden score. */
export function advanceRadiance(state: RadianceState, event: GoldEvent): RadianceState {
  if (state.guaranteed !== (event === 'guaranteed') ||
      (!state.guaranteed && state.radiance >= 9 && event !== 'radiance')) throw new Error('本次结果与保底状态不符')
  switch (event) {
    case 'win': return { radiance: Math.max(0, state.radiance - 2), guaranteed: false }
    case 'miss': return { radiance: Math.min(9, state.radiance + 3), guaranteed: true }
    case 'radiance': return { radiance: 3, guaranteed: false }
    case 'guaranteed': return { radiance: state.radiance, guaranteed: false }
  }
}
