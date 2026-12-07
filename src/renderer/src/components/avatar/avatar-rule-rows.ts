import type { ActionRulePattern, AvatarRule } from '../../../../shared/avatar/avatar-types'
import type { AvatarRulesResult } from '../../../../shared/rpc-contract/avatar-params'

/** One row of the Rules view: an avatar rule, or a workstream's standing rule unioned in. */
export type AvatarRuleRow =
  | { source: 'avatar'; rule: AvatarRule }
  | {
      source: 'workstream'
      workstreamId: string
      rule: { id: string; text: string; createdBy: string; createdAt: number }
    }

function parsedTime(value: string): number {
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : 0
}

/** Every live rule the avatar and your liaisons follow, oldest first. Removed rules are left out. */
export function avatarRuleRows(result: AvatarRulesResult | null): AvatarRuleRow[] {
  if (result === null) {
    return []
  }
  const rows: AvatarRuleRow[] = [
    ...result.rules
      .filter((rule) => rule.state !== 'removed')
      .map((rule): AvatarRuleRow => ({ source: 'avatar', rule })),
    ...result.workstreamRules.flatMap(({ workstreamId, rules }) =>
      rules
        .filter((rule) => rule.removedAt === null)
        .map((rule): AvatarRuleRow => ({
          source: 'workstream',
          workstreamId,
          rule: {
            id: rule.id,
            text: rule.text,
            createdBy: rule.createdBy,
            createdAt: parsedTime(rule.createdAt)
          }
        }))
    )
  ]
  return rows.sort((a, b) => a.rule.createdAt - b.rule.createdAt)
}

/** How many rules are in force: active avatar rules and every live workstream rule, not suggestions. */
export function avatarActiveRuleCount(result: AvatarRulesResult | null): number {
  return avatarRuleRows(result).filter(
    (row) => row.source === 'workstream' || row.rule.state === 'active'
  ).length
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
