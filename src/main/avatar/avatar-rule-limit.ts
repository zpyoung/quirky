import { avatarRuleDelegationLimit } from '../../shared/avatar/avatar-rules'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import type { AvatarFloorReason } from './avatar-floor-hold'

const DELEGABLE_REASONS: ReadonlySet<AvatarFloorReason> = new Set([
  'out-of-scope',
  'unsolicited',
  'inbox-starts-work'
])

/**
 * For a hold card: names the confirmed allow rule that applied to the call and the after-report
 * limit that kept it from covering it. Empty when no such rule applied or the hold has other causes only.
 */
export function undelegatedRuleLimit(
  rules: readonly AvatarRule[],
  actionRuleId: string | null,
  reasons: readonly AvatarFloorReason[]
): { ruleLimit?: string } {
  const rule = actionRuleId === null ? undefined : rules.find((each) => each.id === actionRuleId)
  const limit = rule === undefined ? null : avatarRuleDelegationLimit(rule)
  if (rule === undefined || limit === null || !reasons.some((r) => DELEGABLE_REASONS.has(r))) {
    return {}
  }
  return { ruleLimit: `Your rule "${rule.text}" doesn't cover this. ${limit}` }
}

/** For a change that is always reviewed first: says why your allow rule didn't let it through. */
export function reviewedChangeRuleLimit(
  rules: readonly AvatarRule[],
  actionRuleId: string | null
): { ruleLimit?: string } {
  const rule = actionRuleId === null ? undefined : rules.find((each) => each.id === actionRuleId)
  return rule === undefined
    ? {}
    : {
        ruleLimit: `Your rule "${rule.text}" doesn't cover this. Changes you review first always ask.`
      }
}
