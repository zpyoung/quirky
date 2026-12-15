import type { ActionRulePattern, AvatarRule } from '../../../../shared/avatar/avatar-types'
import type { AvatarRulesResult } from '../../../../shared/rpc-contract/avatar-params'

export type AvatarRuleRow = { source: 'avatar'; rule: AvatarRule }

/** Every live rule the avatar follows, oldest first. Removed rules are left out. */
export function avatarRuleRows(result: AvatarRulesResult | null): AvatarRuleRow[] {
  if (result === null) {
    return []
  }
  return result.rules
    .filter((rule) => rule.state !== 'removed')
    .map((rule): AvatarRuleRow => ({ source: 'avatar', rule }))
    .sort((a, b) => a.rule.createdAt - b.rule.createdAt)
}

/** How many rules are in force: active avatar rules, not suggestions. */
export function avatarActiveRuleCount(result: AvatarRulesResult | null): number {
  return avatarRuleRows(result).filter((row) => row.rule.state === 'active').length
}

/** What an action rule narrows or limits beyond its text, as the rule card and Rules view show it. */
export type AvatarRuleFields = {
  pattern: ActionRulePattern | null
  condition: { verb: string; value: string } | null
  neverRemovesUnmerged: boolean
  holdsOnScriptChange: boolean
}

/** The pattern, condition and fixed limits of an `allowFloor` action rule; null for any other rule. */
export function avatarRuleFields(rule: AvatarRule): AvatarRuleFields | null {
  const action = rule.action
  if (rule.kind !== 'action' || action === null) {
    return null
  }
  const pattern = action.pattern ?? null
  const condition =
    action.condition === undefined ? null : { verb: action.verb, value: action.condition }
  const neverRemovesUnmerged = action.effect === 'allowFloor' && action.verb === 'worktree.rm'
  const holdsOnScriptChange =
    action.effect === 'allowFloor' &&
    action.verb === 'approval.respond' &&
    pattern?.scriptDigest !== undefined
  if (pattern === null && condition === null && !neverRemovesUnmerged && !holdsOnScriptChange) {
    return null
  }
  return { pattern, condition, neverRemovesUnmerged, holdsOnScriptChange }
}
