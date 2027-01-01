import { drawPlanIssue, validPlan, drawRules } from '@shared/drawPlan'
import { matchesDrawRule } from '@shared/drawRules'
import { parseAccountKey } from '@shared/drawAccounts'
import type { AppEntry } from '@shared/types'

export function changeDrawPlan(entry: AppEntry, account: string, rule: string, plan: unknown) {
  if (!entry.addonId || !parseAccountKey(account, entry.addonId)) throw new Error('抽卡账号无效，重新选择后再试')
  if (plan !== null && !validPlan(plan)) throw new Error('请检查预算、目标份数和保底设置')
  if ((rule !== 'manual' && !drawRules(entry.addonId).some(r => r.id === rule)) ||
      (plan && (rule !== plan.rule || !matchesDrawRule(plan, entry.addonId)))) {
    throw new Error('卡池不属于该游戏')
  }
  if (plan) {
    const issue = drawPlanIssue(plan)
    if (issue) throw new Error(issue)
  }
  const plans = (entry.drawPlans ?? []).filter(p => p.account !== account || p.plan.rule !== rule)
  if (plan !== null) plans.push({ account, plan })
  if (plans.length > 256) throw new Error('已达到预算方案数量上限')
  if (plans.length) entry.drawPlans = plans
  else delete entry.drawPlans
}
