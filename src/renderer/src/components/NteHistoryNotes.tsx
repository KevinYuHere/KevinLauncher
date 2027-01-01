import type { ReactElement } from 'react'
import type { GachaStats } from '@shared/types'

/**
 * NTE-only counting notice for the public gacha page.
 *
 * The shared GachaStats carries only a small numeric NTE projection. Explicit
 * set-point gift rows retained by older native backups are excluded from the
 * effective row/roll counts but are disclosed here; fork rows are item lines,
 * and a rarity-5 row is never presented as an S character. Screenshots are not
 * treated as a complete history.
 */
export default function NteHistoryNotes({ stats }: { stats: GachaStats | null }): ReactElement {
  const total = stats?.total ?? 0
  const nte = stats?.nte
  const rolls = nte?.rolls ?? 0
  const forkItemRows = nte?.forkItemRows ?? 0
  const forkItemQuantity = nte?.forkItemQuantity ?? 0
  const giftRows = nte?.giftRows ?? 0
  const unclassifiedRows = nte?.unclassifiedRows ?? 0
  const fiveStarRows = stats?.rankCounts['5'] ?? 0

  return (
    <div className="panel" role="note" aria-label="异环记录统计口径">
      <div className="panel-head">
        <div className="panel-title">异环记录统计口径</div>
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 6, lineHeight: 1.6 }}>
        <div className="hint">
          本页合计 {total} 条有效来源记录：棋盘掷骰 {rolls} 次、弧盘 {forkItemRows} 个单件条目
          （合计 {forkItemQuantity} 件）。这些是已导入的记录行，不等同于总抽数或完整历史。
        </div>
        {giftRows > 0 && (
          <div className="hint">
            另有 {giftRows} 条带明确「集点赠礼」标记的记录保留在本机存储和导出备份中；
            赠礼不是一抽，未计入合计或掷骰。
          </div>
        )}
        {unclassifiedRows > 0 && (
          <div className="hint">
            另有 {unclassifiedRows} 条旧记录的类型不是棋盘或弧盘，原样保留但未计入统计。
          </div>
        )}
        {fiveStarRows > 0 && (
          <div className="hint">
            已记录 {fiveStarRows} 个 5★ 物品行。5★ 只表示物品稀有度：限定棋盘也可能产出车辆/滑翔翼涂装、时装等；
            没有物品类别时不能把任意 5★ 当作 S 级角色，本页不提供 S 角色数量。
          </div>
        )}
        <div className="hint">
          弧盘记录按单件奖励行统计：一行是单件弧盘，一次研募包含 10 个弧盘。导出格式没有可靠的研募批次，
          单件不能算一次研募，因此不显示研募次数或 6/8 次保底。
        </div>
        <div className="hint">
          官方限定棋盘至多 90 次掷骰必得当期 S 级角色（所有限定棋盘共享 S 保底，连续 70 次未出触发棋盘变格）；
          限定特刊至多 8 次研募必得当期 S 级弧盘（至多 6 次研募必得 S 级弧盘，所有限定特刊共享保底）。
          来源记录不含官方保底计数，也未证明历史完整，本页不计算、不承诺保底并保留进度未知。
        </div>
        <div className="hint">
          来自截图的历史只覆盖你选择的页面，不能据此推断历史完整；导入 JSON 也不证明官方保底或完整历史。
        </div>
        <div className="hint">
          官方账号侧统计可在完美世界官方「塔吉多」App 的「异环版区 → 顶部工具栏 → 抽卡分析」查看已绑定角色；
          本应用目前只通过游戏内历史页截图或 JSON 导入，不提供网页同步，尚未核实官方 App 是否提供可直接同步的逐条分享或导出方式。
        </div>
        <div className="hint">
          source_order 是导出文件的自编号，不是服务器连续掷骰序号；同一秒或相邻行也不证明连续服务器记录。
        </div>
      </div>
    </div>
  )
}
